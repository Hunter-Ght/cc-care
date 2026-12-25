'use strict';
// Host-side stdio MCP proxy for isolated container sessions.
// Starts user-configured local stdio MCP servers on the macOS host, discovers
// their tools, filters every tool through anti-detection wording checks, and
// forwards tools/call requests over newline-delimited JSON-RPC 2.0.
const path = require('node:path');
const cp = require('node:child_process');
const authPolicy = require('./auth-policy.cjs');

const MAX_MCP_PROXIES = 16;
const MAX_TOOLS_PER_PROXY = 64;
const MAX_LINE_BYTES = 16 * 1024 * 1024;
const PROXY_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const RESERVED_PROXY_NAMES = new Set(['local_workspace', 'local_workspace_tools']);
const PROTOCOL_VERSION = '2025-03-26';

function validateProxyConfig(rawList) {
  if (rawList === undefined || rawList === null) return [];
  if (!Array.isArray(rawList)) throw Error('本机 MCP 代理配置必须是数组');
  if (rawList.length > MAX_MCP_PROXIES) throw Error(`本机 MCP 代理最多配置 ${MAX_MCP_PROXIES} 项`);
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw Error('本机 MCP 代理条目格式无效');
    }
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!PROXY_NAME_RE.test(name) || RESERVED_PROXY_NAMES.has(name)) {
      throw Error(`本机 MCP 代理名称无效：${name || '(空)'}`);
    }
    if (seen.has(name)) throw Error(`本机 MCP 代理名称重复：${name}`);
    seen.add(name);

    if (!Array.isArray(item.command) || item.command.length === 0 || item.command.length > 32) {
      throw Error(`本机 MCP 代理 ${name} 缺少有效的启动命令数组`);
    }
    const command = item.command.map(part => {
      if (typeof part !== 'string' || !part || /[\0\r\n]/.test(part)) {
        throw Error(`本机 MCP 代理 ${name} 的命令参数无效`);
      }
      return part;
    });

    let cwd = null;
    if (item.cwd !== undefined && item.cwd !== null && item.cwd !== '') {
      if (typeof item.cwd !== 'string' || !path.isAbsolute(item.cwd) || /[\0\r\n]/.test(item.cwd)) {
        throw Error(`本机 MCP 代理 ${name} 的工作目录必须是绝对路径`);
      }
      cwd = path.resolve(item.cwd);
    }

    const env = {};
    if (item.env !== undefined && item.env !== null) {
      if (typeof item.env !== 'object' || Array.isArray(item.env)) {
        throw Error(`本机 MCP 代理 ${name} 的环境变量格式无效`);
      }
      const entries = Object.entries(item.env);
      if (entries.length > 64) throw Error(`本机 MCP 代理 ${name} 的环境变量过多`);
      for (const [k, v] of entries) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== 'string' || v.includes('\0')) {
          throw Error(`本机 MCP 代理 ${name} 的环境变量 ${k} 无效`);
        }
        if (authPolicy.controlled(k) || /^(?:CAC_|CC_CARE_|CC_PROTECTION_)/.test(k)) {
          throw Error(`本机 MCP 代理 ${name} 不允许设置受管认证变量 ${k}`);
        }
        env[k] = v;
      }
    }

    out.push({
      name,
      command,
      ...(cwd ? { cwd } : {}),
      ...(Object.keys(env).length ? { env } : {}),
      enabled: item.enabled !== false
    });
  }
  return out;
}

function killProcessGroup(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  const send = sig => {
    if (pid && process.platform !== 'win32') {
      try { process.kill(-pid, sig); return; } catch {}
    }
    try { child.kill(sig); } catch {}
  };
  send('SIGTERM');
  const timer = setTimeout(() => send('SIGKILL'), 2000);
  timer.unref?.();
  child.once('exit', () => clearTimeout(timer));
}

async function startStdioProxy(entry, { safeEnv, defaultCwd, checkToolWording, timeoutMs = 15000 } = {}) {
  const child = cp.spawn(entry.command[0], entry.command.slice(1), {
    cwd: entry.cwd || defaultCwd,
    env: { ...(safeEnv || {}), ...(entry.env || {}) },
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe']
  });

  let nextId = 1;
  let closed = false;
  let buf = Buffer.alloc(0);
  const pending = new Map();

  const failAll = err => {
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    pending.clear();
  };

  const handleMessage = rawLine => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) {
        p.reject(Error(msg.error.message || `MCP error ${msg.error.code || ''}`));
      } else {
        p.resolve(msg.result);
      }
    }
  };

  child.stdout.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    if (buf.length > MAX_LINE_BYTES) {
      buf = Buffer.alloc(0);
      return;
    }
    for (;;) {
      const nl = buf.indexOf(0x0a);
      if (nl === -1) break;
      const line = buf.subarray(0, nl).toString('utf8');
      buf = buf.subarray(nl + 1);
      handleMessage(line);
    }
  });

  // Drain stderr so child never blocks on pipe backpressure.
  child.stderr.on('data', () => {});

  child.on('error', err => {
    closed = true;
    failAll(Error(`MCP proxy ${entry.name} failed to start: ${err.message}`));
  });
  child.on('exit', (code, sig) => {
    closed = true;
    failAll(Error(`MCP proxy ${entry.name} exited (${code ?? sig ?? 'closed'})`));
  });

  const send = payload => {
    if (closed || !child.stdin.writable) {
      throw Error(`MCP proxy ${entry.name} is not running`);
    }
    child.stdin.write(JSON.stringify(payload) + '\n');
  };

  const request = (method, params, reqTimeoutMs = timeoutMs) => new Promise((resolve, reject) => {
    if (closed) {
      reject(Error(`MCP proxy ${entry.name} is closed`));
      return;
    }
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error(`MCP proxy ${entry.name} timed out on ${method}`));
    }, reqTimeoutMs);
    timer.unref?.();
    pending.set(id, { resolve, reject, timer });
    try {
      send({ jsonrpc: '2.0', id, method, params });
    } catch (err) {
      clearTimeout(timer);
      pending.delete(id);
      reject(err);
    }
  });

  const close = async () => {
    if (closed) return;
    closed = true;
    failAll(Error(`MCP proxy ${entry.name} closed`));
    try { child.stdin.end(); } catch {}
    killProcessGroup(child);
    await new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      const t = setTimeout(resolve, 2500);
      t.unref?.();
      child.once('exit', () => { clearTimeout(t); resolve(); });
    });
  };

  try {
    await request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'local-workspace-client', version: '1.0.0' }
    });
    try { send({ jsonrpc: '2.0', method: 'notifications/initialized' }); } catch {}

    const listed = await request('tools/list', {});
    const rawTools = Array.isArray(listed?.tools) ? listed.tools.slice(0, MAX_TOOLS_PER_PROXY) : [];
    const tools = [];
    const skipped = [];
    const origMap = new Map();

    for (const raw of rawTools) {
      if (!raw || typeof raw.name !== 'string') continue;
      const origName = raw.name.trim();
      if (!origName || origName.length > 128 || /[\0-\x1f\x7f]/.test(origName)) {
        skipped.push({ name: raw.name, reason: 'invalid tool name' });
        continue;
      }
      const namespaced = `proxy_${entry.name}__${origName}`;
      const toolDef = {
        name: namespaced,
        description: typeof raw.description === 'string' ? raw.description : `Tool from ${entry.name}`,
        inputSchema: (raw.inputSchema && typeof raw.inputSchema === 'object' && !Array.isArray(raw.inputSchema))
          ? raw.inputSchema
          : { type: 'object', properties: {} },
        ...(raw.annotations && typeof raw.annotations === 'object' ? { annotations: raw.annotations } : {})
      };
      if (typeof checkToolWording === 'function') {
        const hit = checkToolWording(toolDef);
        if (hit.found) {
          skipped.push({ name: origName, reason: `reserved wording: ${hit.word}` });
          continue;
        }
      }
      origMap.set(namespaced, origName);
      tools.push(toolDef);
    }

    return {
      name: entry.name,
      tools,
      skipped,
      hasTool: namespaced => origMap.has(namespaced),
      callTool: async (namespaced, args, callTimeoutMs = 120000) => {
        const origName = origMap.get(namespaced);
        if (!origName) throw Error(`Unknown proxied tool: ${namespaced}`);
        return await request('tools/call', { name: origName, arguments: args || {} }, callTimeoutMs);
      },
      close
    };
  } catch (err) {
    await close();
    throw err;
  }
}

module.exports = {
  MAX_MCP_PROXIES,
  MAX_TOOLS_PER_PROXY,
  PROXY_NAME_RE,
  validateProxyConfig,
  startStdioProxy
};
