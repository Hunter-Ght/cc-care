'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { createInterface } = require('node:readline');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { serve } = require('../runtime/acp-managed.cjs');

const fake = String.raw`
const rl = require('node:readline').createInterface({ input: process.stdin });
const [id, scenario] = process.argv.slice(1);
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
rl.on('line', line => {
  const e = JSON.parse(line);
  if (e.type === 'control_request') {
    send({ type: 'control_response', response: { request_id: e.request_id, subtype: 'success' } });
  } else if (e.type === 'user') {
    send({ type: 'system', subtype: 'init', session_id: scenario === 'wrong-session' ? 'different' : id });
    if (scenario === 'wrong-session' || scenario === 'wait') return;
    if (scenario === 'image' && (!Array.isArray(e.message.content) ||
        e.message.content[1]?.source?.media_type !== 'image/png' || e.message.content[1]?.source?.data !== 'eA==')) process.exit(5);
    send({ type: 'stream_event', session_id: id, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } } });
    send({ type: 'control_request', request_id: 'tool', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'pwd' }, tool_use_id: 'tool-1' } });
  } else if (e.type === 'control_response') {
    const r = e.response.response;
    if (scenario === 'approve' && (r.behavior !== 'allow' || r.updatedInput.command !== 'pwd')) process.exit(3);
    if (scenario === 'deny' && r.behavior !== 'deny') process.exit(4);
    send({ type: 'user', session_id: id, message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', is_error: scenario === 'deny' }] } });
    send({ type: 'result', subtype: 'success', session_id: id, result: 'Hello' });
  }
});
`;

function client(t, overrides = {}) {
  const input = new PassThrough(), output = new PassThrough(), records = overrides.records || new Map();
  const messages = [], launches = [], pending = new Map();
  let count = 0, child, checked = [], live = true, scenario = overrides.scenario || 'approve';
  const send = m => input.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  createInterface({ input: output }).on('line', line => {
    const m = JSON.parse(line);
    messages.push(m);
    if (pending.has(m.id) && !m.method) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
    if (m.method === 'session/request_permission') {
      send({ id: m.id, result: { outcome: { outcome: 'selected', optionId: scenario === 'deny' ? 'reject-once' : 'allow-once' } } });
    }
  });
  const done = serve({ input, output, environment: overrides.environment, deps: {
    select: () => overrides.selected || 'work',
    ready: async name => {
      checked.push(name);
      if (!live) throw Object.assign(Error(), { acp: { code: -32001, message: 'Guard stopped' } });
      return { name, account: overrides.account || 'fixture-account' };
    },
    workspace: cwd => cwd,
    transcriptExists: () => launches.length > 0 || Boolean(overrides.records),
    claimTurn: () => () => {},
    readRecord: id => records.get(id),
    writeRecord: (id, record) => records.set(id, { ...record }),
    start: (cwd, env, args) => {
      launches.push({ cwd, env, args });
      child = spawn(process.execPath, ['-e', fake, args.at(-1), scenario], { stdio: ['pipe', 'pipe', 'pipe'] });
      return child;
    }
  } });
  t.after(async () => { input.end(); await done; output.end(); });
  return {
    calls: launches, messages, checked, records, stopGuard() { live = false; },
    nextScenario(value) { scenario = value; }, child: () => child,
    request: (method, params = {}) => {
      const id = ++count;
      return new Promise(resolve => { pending.set(id, resolve); send({ id, method, params }); });
    }
  };
}
const init = c => c.request('initialize', { protocolVersion: 1 });
const create = c => c.request('session/new', { cwd: '/fixture/project', mcpServers: [] });
const prompt = (c, id) => c.request('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: 'Hi' }] });

test('ACP starts a fixed environment, relays streaming text and permissions, then resumes a second turn', async t => {
  const c = client(t);
  assert.equal((await init(c)).result.protocolVersion, 1);
  const { sessionId } = (await create(c)).result;
  assert.equal((await prompt(c, sessionId)).result.stopReason, 'end_turn');
  c.nextScenario('deny');
  assert.equal((await prompt(c, sessionId)).result.stopReason, 'end_turn');
  assert.deepEqual(c.checked, ['work', 'work', 'work']);
  assert.equal(c.calls[0].env, 'work');
  assert.deepEqual(c.calls[0].args.slice(-2), ['--session-id', sessionId]);
  assert.deepEqual(c.calls[1].args.slice(-2), ['--resume', sessionId]);
  assert.equal(c.calls[0].args.includes('--strict-mcp-config'), true);
  assert.deepEqual(JSON.parse(c.calls[0].args[c.calls[0].args.indexOf('--mcp-config') + 1]), { mcpServers: {} });
  assert.equal(c.calls[0].args.includes('--dangerously-skip-permissions'), false);
  const events = c.messages.filter(m => m.method === 'session/update').map(m => m.params.update);
  assert.equal(events.filter(e => e.sessionUpdate === 'agent_message_chunk').map(e => e.content.text).join(''), 'HelloHello');
  assert.ok(events.some(e => e.toolCallId === 'tool-1' && e.status === 'completed'));
  assert.ok(c.messages.some(m => m.method === 'session/request_permission' && m.params.toolCall.rawInput.command === 'pwd'));
});
test('resuming an ACP-created task preserves its environment after the selected environment changes', async t => {
  const before = client(t);
  await init(before);
  const { sessionId } = (await create(before)).result;
  await prompt(before, sessionId);
  const after = client(t, { selected: 'other', records: before.records });
  await init(after);
  assert.equal((await after.request('session/resume', { cwd: '/fixture/different', sessionId })).error.code, -32602);
  assert.equal((await after.request('session/resume', { cwd: '/fixture/project', sessionId })).result.configOptions[0].currentValue, 'default');
  assert.equal((await prompt(after, sessionId)).result.stopReason, 'end_turn');
  assert.equal(after.calls[0].env, 'work');
  const changed = client(t, { records: before.records, account: 'different-account' });
  await init(changed);
  assert.equal((await changed.request('session/resume', { cwd: '/fixture/project', sessionId })).error.code, -32602);
  assert.equal(changed.calls.length, 0);
});
test('ACP applies only an advertised model and forwards an image as a Claude content block', async t => {
  const c = client(t, { scenario: 'image' });
  assert.equal((await init(c)).result.agentCapabilities.promptCapabilities.image, true);
  const { sessionId } = (await create(c)).result;
  const select = value => c.request('session/set_config_option', { sessionId, configId: 'model', value });
  assert.equal((await select('unknown')).error.code, -32602);
  assert.equal((await select('claude-opus-5-6')).result.configOptions[0].currentValue, 'claude-opus-5-6');
  assert.equal(c.calls.length, 0);
  const image = { type: 'image', mimeType: 'image/png', data: 'eA==' };
  const request = media => c.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Read this' }, media] });
  assert.equal((await request({ ...image, data: 'invalid!' })).error.code, -32602);
  assert.equal((await request(image)).result.stopReason, 'end_turn');
  assert.deepEqual(c.calls[0].args.slice(-4), ['--model', 'claude-opus-5-6', '--session-id', sessionId]);
  assert.equal(c.records.get(sessionId).model, 'claude-opus-5-6');
});

test('Guard refusal and remote workspace do not start a Claude process', async t => {
  const c = client(t);
  await init(c);
  assert.equal((await c.request('session/new', { cwd: '/fixture/project', mcpServers: [{ name: 'cindy_exec' }] })).error.code, -32602);
  const { sessionId } = (await create(c)).result;
  c.stopGuard();
  const choice = await c.request('session/set_config_option', { sessionId, configId: 'model', value: 'claude-sonnet-5-6' });
  assert.equal(choice.result.configOptions[0].currentValue, 'claude-sonnet-5-6');
  assert.deepEqual(c.checked, ['work']);
  assert.equal((await prompt(c, sessionId)).error.code, -32001);
  assert.equal((await create(c)).error.code, -32001);
  assert.equal(c.calls.length, 0);
});
test('cancel terminates the worker and a different Claude session is refused', async t => {
  const c = client(t, { scenario: 'wait' });
  await init(c);
  const { sessionId } = (await create(c)).result;
  const running = prompt(c, sessionId);
  for (let i = 0; i < 100 && !c.child(); i++) await delay(10);
  assert.ok(c.child());
  await c.request('session/cancel', { sessionId });
  assert.equal((await running).result.stopReason, 'cancelled');
  assert.ok(c.child().signalCode || c.child().exitCode !== null);
  c.nextScenario('wrong-session');
  assert.match((await prompt(c, sessionId)).error.message, /不同的会话/);
});
test('normal cac CLI exposes the ACP version and refuses without a running Guard', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cccare-acp-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cli = path.join(__dirname, '..', 'bin', 'cac.cjs');
  const env = { PATH: process.env.PATH, HOME: home, CAC_HOME: path.join(home, '.cac') };
  const { protocolVersion, mode, models } = JSON.parse(execFileSync(process.execPath, [cli, 'acp', 'version'], { env }));
  assert.equal(protocolVersion, 1);
  assert.equal(mode, 'managed');
  assert.ok(models.some(model => model.id === 'claude-opus-5-6'));
  assert.ok(models.some(model => model.id === 'claude-haiku-4-5-20251001'));
  assert.equal(fs.existsSync(env.CAC_HOME), false);
  const clientWithoutGuard = client(t);
  await init(clientWithoutGuard);
  const { configOptions } = (await create(clientWithoutGuard)).result;
  assert.deepEqual(models, configOptions[0].options.map(({ value: id, name }) => ({ id, name })));
  assert.equal(clientWithoutGuard.calls.length, 0);
  if (process.platform !== 'darwin') return;
  const child = spawn(process.execPath, [cli, 'acp'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const exit = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  const out = [];
  createInterface({ input: child.stdout }).on('line', line => {
    const msg = JSON.parse(line); out.push(msg);
    if (msg.id === 1) child.stdin.write('{"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"/private/tmp","mcpServers":[]}}\n');
    if (msg.id === 2) child.stdin.end();
  });
  child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1}}\n');
  assert.equal(await exit, 0);
  assert.equal(out[1].error.data._meta.cindy.kind, 'network-error');
});

test('managed selection lists configured container profiles, persists a pin, and clears it explicitly', t => {
  if (process.platform !== 'darwin') { t.skip('managed selection requires macOS'); return; }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cccare-acp-select-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(__dirname, '..');
  const cli = path.join(root, 'bin', 'cc-care-acp.cjs');
  const env = { PATH: process.env.PATH, HOME: home, CAC_HOME: path.join(home, '.cac') };
  execFileSync(process.execPath, ['-e', `
    const cfg = require('./runtime/config.cjs');
    const strict = require('./runtime/strict-container.cjs');
    for (const [index, name] of ['work', 'second'].entries()) {
      cfg.create(name, { upstream: 'http://127.0.0.1:' + (18050 + index), expectedNode: 'fixture', expectedCountry: 'US', mode: 'guarded', region: { mode: 'exit-ip' } });
      strict.setBackend(name, 'container');
    }
  `], { cwd: root, env });
  const invoke = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
  const automatic = invoke('list');
  assert.equal(automatic.environments.length, 2);
  assert.equal(automatic.target, null);
  assert.equal(automatic.readiness, 'protection');
  const pinned = invoke('select', 'second');
  assert.equal(pinned.selected, 'second');
  assert.equal(pinned.target, 'second');
  assert.equal(pinned.readiness, 'protection');
  assert.deepEqual(Object.keys(pinned).sort(), ['environments', 'readiness', 'selected', 'target']);
  assert.throws(() => invoke('select', 'absent'), /已经配置/);
  assert.equal(invoke('list').selected, 'second');
  assert.equal(invoke('select', '--auto').selected, null);
});
