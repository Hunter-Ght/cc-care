'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const support = require('../runtime/platform/support.cjs');

const actions = [...new Set([...fs.readFileSync(path.join(__dirname, '../runtime/desktop.cjs'), 'utf8').matchAll(/action==='([a-z0-9-]+)'/g)].map(m => m[1]))];

test('every macOS desktop action keeps working; Windows-only actions are refused on macOS', () => {
  for (const action of actions) {
    const windowsOnly = /^(wfp-|win-autostart)/.test(action);
    if (windowsOnly) assert.throws(() => support.assertAction(action, 'darwin'), /暂不支持/, action);
    else assert.doesNotThrow(() => support.assertAction(action, 'darwin'), action);
  }
});

test('Windows refuses features written for macOS and anything unknown', () => {
  for (const action of ['browser-web', 'extension-install', 'strict-prepare', 'clash-setup-plan', 'app-update-check', 'data-export', 'wfp-bind', 'cli-network-sandbox-set', 'terminal-open', 'account-login-terminal', 'made-up-action'])
    assert.throws(() => support.assertAction(action, 'win32'), e => e.code === 'CC_PLATFORM_UNSUPPORTED', action);
  for (const action of ['environments', 'environment-create', 'private-engine-plan', 'ready', 'live-status', 'dev-acceleration-apply', 'platform-info'])
    assert.doesNotThrow(() => support.assertAction(action, 'win32'), action);
});

test('every desktop action belongs to a feature, so Windows cannot reach one by omission', () => {
  for (const action of actions) assert.notEqual(support.featureOf(action), undefined, action);
});

test('a Windows build is preview until every core feature is accepted on a real machine', () => {
  const r = support.report('win32');
  assert.equal(r.releaseReady, false);
  assert.deepEqual(r.notReady, support.RELEASE_CORE.filter(id => support.status(id, 'win32') !== 'available'));
  assert.equal(support.report('darwin').releaseReady, true);
});

test('Windows never offers the transit listener for developer downloads', () => {
  const accel = require('../runtime/dev-acceleration.cjs');
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    assert.throws(() => accel.validate({ engine: { kind: 'private-mihomo', devAcceleration: { categories: ['github'], via: 'transit', port: 24105 } } }), /本机网络/);
    assert.throws(() => accel.validate({ engine: { kind: 'private-mihomo', devAcceleration: { categories: ['github'] } } }), /本机网络/, 'legacy configs default to transit');
  } finally { Object.defineProperty(process, 'platform', original); }
});
