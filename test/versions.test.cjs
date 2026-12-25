'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const cfg = require('../runtime/config.cjs');
const versions = require('../runtime/versions.cjs');
let dir;
// Stand-in for the HTTPS download (runtime/versions.cjs get): never touches the network.
const fake = body => async url => { const value = body(url); const { Readable } = require('node:stream'); return { stream: Readable.from([Buffer.from(value)]), text: async () => value, json: async () => JSON.parse(value) }; };
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-versions-')); process.env.CAC_HOME = path.join(dir, 'state'); });
afterEach(() => { delete process.env.CAC_HOME; fs.rmSync(dir, { recursive: true, force: true }); });
test('managed download verifies SHA256 and installs only the selected version', { skip: process.platform !== 'darwin' }, async () => {
  const binary = '#!/bin/sh\nexit 0\n'; const checksum = crypto.createHash('sha256').update(binary).digest('hex');
  const get = fake(url => url.endsWith('/latest') ? '2.1.999\n' : url.endsWith('/manifest.json') ? JSON.stringify({ platforms: { [`darwin-${process.arch}`]: { checksum } } }) : binary);
  const result = await versions.install('latest', { get }); assert.equal(result.version, '2.1.999'); assert.equal(fs.readFileSync(result.binary, 'utf8'), binary); assert.deepEqual(versions.list(), ['2.1.999']);
});
test('bad download checksum never publishes an executable', { skip: process.platform !== 'darwin' }, async () => {
  const get = fake(url => url.endsWith('/manifest.json') ? JSON.stringify({ platforms: { [`darwin-${process.arch}`]: { checksum: '0'.repeat(64) } } }) : 'wrong-binary');
  await assert.rejects(versions.install('2.1.999', { get }), /checksum/); assert.deepEqual(versions.list(), []);
});
test('version removal refuses both managed and legacy references', () => {
  const c = cfg.create('work', { mode: 'isolated' }); const base = path.join(cfg.home(), 'versions', '2.1.999'); fs.mkdirSync(base, { recursive: true }); fs.writeFileSync(path.join(base, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  versions.pin(c.name, '2.1.999'); assert.throws(() => versions.uninstall('2.1.999'), /referenced/);
  const current = cfg.load(c.name); delete current.binary; cfg.writeJSON(path.join(cfg.envDir(c.name), 'managed.json'), current); fs.writeFileSync(path.join(cfg.envDir(c.name), 'version'), '2.1.999');
  assert.throws(() => versions.uninstall('2.1.999'), /legacy/);
});
