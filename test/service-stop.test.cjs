'use strict';
// Every launchctl call is replaced before loading deploy.cjs. These tests never
// load, unload or inspect a real launchd job on the development Mac.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const label = 'local.cac.guard.test_stop_fixture';
const missing = () => Object.assign(new Error('missing fixture job'), {
  status: 113, stderr: Buffer.from(`Bad request.\nCould not find service "${label}" in domain for user gui: ${process.getuid()}\n`)
});
function fixture(steps, run) {
  const originalExec = cp.execFileSync, platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const id = require.resolve('../runtime/deploy.cjs');
  const calls = [];
  cp.execFileSync = (file, args, options) => {
    calls.push(args[0]);
    assert.equal(file, '/bin/launchctl');
    assert.equal(args[1], `gui/${process.getuid()}/${label}`);
    assert.equal(options.timeout, 3000);
    const step = steps.shift();
    assert.ok(step, 'No unexpected command may reach the real system');
    assert.equal(args[0], step.action);
    if (step.error) throw step.error;
    return step.output || '';
  };
  Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
  delete require.cache[id];
  try { run(require(id), calls); assert.equal(steps.length, 0); }
  finally { cp.execFileSync = originalExec; Object.defineProperty(process, 'platform', platform); delete require.cache[id]; }
}
const stopped = d => d.service({ name: 'test_stop_fixture' }, 'stop');
test('stopping an explicitly absent Guard is an idempotent no-op', () => {
  fixture([{ action: 'print', error: missing() }], (d, calls) => {
    assert.deepEqual(stopped(d), { loaded: false, changed: false });
    assert.deepEqual(calls, ['print']);
  });
});
test('loaded Guard is unloaded and absence confirmed before reporting success', () => {
  fixture([{ action: 'print' }, { action: 'bootout' }, { action: 'print', error: missing() }, { action: 'print', error: missing() }], d => {
    assert.deepEqual(stopped(d), { loaded: false, changed: true });
  });
});
test('a simultaneous stop is accepted only after confirmed service absence', () => {
  fixture([{ action: 'print' }, { action: 'bootout', error: missing() }, { action: 'print', error: missing() }], d => {
    assert.deepEqual(stopped(d), { loaded: false, changed: false });
  });
});
for (const [name, error] of [
  ['permission denied', Object.assign(new Error('denied'), { status: 1, stderr: Buffer.from('Operation not permitted') })],
  ['timeout', Object.assign(new Error('timed out'), { code: 'ETIMEDOUT', signal: 'SIGTERM', stderr: missing().stderr })],
  ['wrong job absent', Object.assign(missing(), { stderr: Buffer.from('Could not find service "other.job" in domain for user gui: '+process.getuid()) })],
  ['GUI domain unavailable', Object.assign(new Error('unknown domain'), { status: 125, stderr: Buffer.from('Could not find domain for user gui: '+process.getuid()) })]
]) {
  test(`uncertain initial observation (${name}) cannot become a successful stop`, () => {
    fixture([{ action: 'print', error }], (d, calls) => {
      assert.throws(() => stopped(d), /Cannot verify/); assert.deepEqual(calls, ['print']);
    });
  });
}
test('post-unload observation failure is retained rather than treated as stopped', () => {
  fixture([{ action: 'print' }, { action: 'bootout' }, { action: 'print', error: Object.assign(new Error('denied'), { status: 1 }) }], d => {
    assert.throws(() => stopped(d), /Cannot verify/);
  });
});
test('a failed unload with a job still present remains an error', () => {
  const failure = Object.assign(new Error('fixture unload failed'), { status: 1 });
  fixture([{ action: 'print' }, { action: 'bootout', error: failure }, { action: 'print' }], d => {
    assert.throws(() => stopped(d), /fixture unload failed/);
  });
});
