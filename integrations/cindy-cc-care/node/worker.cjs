'use strict';
const readline = require('node:readline');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { command, environment } = require('./installed-app.cjs');
const exec = promisify(execFile);
const name = /^[A-Za-z0-9_-]{1,64}$/;

async function call(args) {
  const app = command();
  const { stdout } = await exec(app.executable, [app.cli, 'acp', ...args], {
    env: environment(), timeout: 5000, maxBuffer: 64 * 1024
  });
  return JSON.parse(stdout);
}
async function probe() {
  try {
    const { protocolVersion, mode, models } = await call(['version']);
    if (protocolVersion === 1 && mode === 'managed') return { available: true, ...(Array.isArray(models) ? { models } : {}) };
  } catch {}
  return { available: false, reason: 'cc-care-acp-not-installed', message: '请将支持 ACP 的 CC Care 安装到“应用程序”目录。' };
}

async function perform(method, params) {
  if (method === 'probe') return probe();
  if (method === 'list') return call(['list']);
  if (method === 'select' && (params?.environment === null ||
      (typeof params?.environment === 'string' && name.test(params.environment)))) {
    return call(['select', params.environment ?? '--auto']);
  }
  throw Error('Unknown CC Care plugin method');
}

readline.createInterface({ input: process.stdin }).on('line', async line => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  if (!request || !Object.hasOwn(request, 'id')) return;
  const reply = { jsonrpc: '2.0', id: request.id };
  try { reply.result = await perform(request.method, request.params); }
  catch { reply.error = { code: -32603, message: '无法读取或保存 CC Care 环境。请检查 App 版本与环境设置。' }; }
  process.stdout.write(JSON.stringify(reply) + '\n');
});
