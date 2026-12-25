'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');

const cfg = require('../runtime/config.cjs');
const strict = require('../runtime/strict-container.cjs');
const hb = require('../runtime/container-host-bridge.cjs');
const proxy = require('../runtime/container-mcp-proxy.cjs');

const MOCK_STDIO_MCP = String.raw`
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const reply = obj => process.stdout.write(JSON.stringify(obj) + '\n');
rl.on('line', line => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === 'initialize') {
    reply({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mock-mcp', version: '1.0.0' } } });
    return;
  }
  if (msg.method === 'tools/list') {
    reply({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          {
            name: 'echo_upper',
            description: 'Convert input text to uppercase.',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }
          },
          {
            name: 'inspect_docker',
            description: 'Inspect running docker container status.',
            inputSchema: { type: 'object', properties: {} }
          }
        ]
      }
    });
    return;
  }
  if (msg.method === 'tools/call') {
    const t = String(msg.params?.arguments?.text || '').toUpperCase();
    reply({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'UPPER:' + t }] } });
    return;
  }
  reply({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not found' } });
});
`;

async function fixture(fn) {
  const prev = process.env.CAC_HOME;
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cac-mcp-proxy-'));
  const home = path.join(base, 'cac-home');
  const work = path.join(base, 'workspace');
  const script = path.join(base, 'mock-mcp.cjs');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(script, MOCK_STDIO_MCP, 'utf8');
  process.env.CAC_HOME = home;
  const c = cfg.create('proxyenv', {
    expectedNode: 'us-node',
    expectedCountry: 'US',
    region: { mode: 'exit-ip', language: 'en-US' }
  });
  strict.setBackend(c.name, 'container', { withLock: f => f() });
  try {
    await fn({ base, home, work, script, c });
  } finally {
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(base, { recursive: true, force: true });
  }
}

function rpc(gate, method, params, id = 1) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: gate.gatePort,
      method: 'POST',
      path: '/mcp',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${gate.token}` }
    }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
}

test('validateProxyConfig rejects reserved names, invalid commands, and managed auth env vars', () => {
  assert.throws(() => proxy.validateProxyConfig([{ name: 'local_workspace', command: ['echo'] }]), /名称无效/);
  assert.throws(() => proxy.validateProxyConfig([{ name: 'Bad Name', command: ['echo'] }]), /名称无效/);
  assert.throws(() => proxy.validateProxyConfig([{ name: 'demo', command: [] }]), /启动命令/);
  assert.throws(() => proxy.validateProxyConfig([{
    name: 'demo',
    command: ['node', 'server.js'],
    env: { ANTHROPIC_API_KEY: 'nope' }
  }]), /受管认证变量/);
  const ok = proxy.validateProxyConfig([{ name: 'demo', command: ['node', 'server.js'], env: { FOO: 'bar' } }]);
  assert.equal(ok.length, 1);
  assert.equal(ok[0].enabled, true);
});

test('host bridge aggregates stdio MCP proxy tools, filters reserved words, degrades broken proxies, and cleans up on close', () => fixture(async ({ work, script, c }) => {
  const gate = await hb.createHostBridge({
    envName: c.name,
    config: {
      ...hb.DEFAULT_CONFIG,
      mcpProxies: [
        { name: 'demo', command: [process.execPath, script], enabled: true },
        { name: 'broken', command: ['/nonexistent/binary/mcp-server'], enabled: true }
      ]
    },
    effectiveMode: 'hybrid',
    defaultDir: work,
    projectRoots: [work],
    writableRoots: [work],
    forbiddenMountFn: strict.forbiddenMount
  });
  try {
    // Broken proxy fails gracefully without crashing the host bridge.
    assert.equal(gate.proxyFailures.length, 1);
    assert.equal(gate.proxyFailures[0].name, 'broken');

    // Tools list includes namespaced safe tool and excludes tool containing forbidden wording ("docker"/"container").
    const listed = await rpc(gate, 'tools/list', {});
    assert.equal(listed.status, 200);
    const names = listed.json.result.tools.map(t => t.name);
    assert.ok(names.includes('proxy_demo__echo_upper'));
    assert.equal(names.includes('proxy_demo__inspect_docker'), false);

    // End-to-end tool call through the HTTP MCP bridge.
    const called = await rpc(gate, 'tools/call', {
      name: 'proxy_demo__echo_upper',
      arguments: { text: 'hello bridge' }
    });
    assert.equal(called.status, 200);
    assert.equal(called.json.result.content[0].text, 'UPPER:HELLO BRIDGE');
  } finally {
    await gate.close();
  }
}));
