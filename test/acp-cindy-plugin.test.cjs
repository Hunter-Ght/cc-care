'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.join(__dirname, '..', 'integrations', 'cindy-cc-care');

test('Cindy publishes the managed engine and uses the plugin setting action for new tasks', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ghost.json'), 'utf8'));
  const calls = [], network = [], messages = [];
  const options = { available: true, models: [{ id: 'claude-opus-5-6', name: 'Claude Opus 5.6' }] };
  let channel, hostEvent;
  class Channel {
    constructor(name) {
      assert.equal(name, 'cc-care-acp-settings');
      channel = this;
    }
    postMessage(message) { messages.push(message); }
  }
  vm.runInNewContext(fs.readFileSync(path.join(root, manifest.entry), 'utf8'), {
    BroadcastChannel: Channel,
    cindy: {
      node: { request: async request => {
        calls.push(request);
        return { ok: true, result: request.method === 'probe' ? options : { selected: request.params.environment, environments: [] } };
      } },
      onHostMessage: handler => { hostEvent = handler; }
    },
    fetch: async (route, config) => network.push({ route, config })
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(network[0].config.body), {
    harnesses: [{ id: manifest.harnesses[0].id, ...options }]
  });
  assert.equal(network[0].route, '/harnesses');
  hostEvent({ type: 'harnesses-refresh-requested' });
  await channel.onmessage({ data: { type: 'request', id: 'save', action: 'select', environment: 'work' } });
  await channel.onmessage({ data: { type: 'request', id: 'unapproved', action: 'exec', environment: 'work' } });
  assert.deepEqual(calls.map(call => call.method), ['probe', 'probe', 'select']);
  assert.equal(calls[2].params.environment, 'work');
  assert.equal(messages[0].id, 'save');
  assert.equal(messages[0].result.selected, 'work');
  assert.equal(manifest.harnesses[0].standaloneProvider, true);
  assert.equal(Object.hasOwn(manifest.harnesses[0], 'hostModelRouting'), false);
  assert.ok(manifest.node.entries.includes(manifest.harnesses[0].entry));
});

test('the bundled Cindy package is reproducible and excludes files outside its release inventory', t => {
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cccare-cindy-package-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const script = path.join(__dirname, '..', 'scripts', 'package-cindy-plugin.py');
  const a = path.join(temp, 'a.cindy'), b = path.join(temp, 'b.cindy');
  for (const archive of [a, b]) execFileSync('python3', [script, archive]);
  assert.deepEqual(fs.readFileSync(a), fs.readFileSync(b));
  execFileSync('python3', [script, '--verify', a]);
  execFileSync('python3', ['-c', 'from zipfile import ZipFile; import sys\nwith ZipFile(sys.argv[1], "a") as z: z.writestr("config.local.json", "{}")', b]);
  assert.throws(() => execFileSync('python3', [script, '--verify', b], { stdio: 'pipe' }), /Unexpected files/);
});
