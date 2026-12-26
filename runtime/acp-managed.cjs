'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');
const { sanitizeConfigOptions, validateSetConfigOption } = require('./acp-config-options.cjs');

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const LIMIT = 8 * 1024 * 1024;
const INIT = 'cccare-initialize';
const FLAGS = ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
  '--include-partial-messages', '--permission-mode', 'default', '--permission-prompt-tool', 'stdio',
  '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'];

// Shared by the offline picker and the ACP session. Named models are present
// in the reviewed Claude CLI. Claude still decides account access on each turn.
const MODELS = [
  { value: 'default', name: 'Claude Default' },
  { value: 'opus', name: 'Claude Opus (Auto)' },
  { value: 'sonnet', name: 'Claude Sonnet (Auto)' },
  { value: 'haiku', name: 'Claude Haiku (Auto)' },
  { value: 'claude-opus-5-6', name: 'Claude Opus 5.6' },
  { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
  { value: 'claude-opus-4-8', name: 'Claude Opus 4.8' },
  { value: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6' },
  { value: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  { value: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
  { value: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
  { value: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5' }
];
const modelOptions = currentValue => sanitizeConfigOptions([
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue, options: MODELS }
]);
const validModel = value => MODELS.some(model => model.value === value);

function preferencesFile() { return path.join(cfg.home(), 'acp-preferences.json'); }
function preference() {
  const file = preferencesFile();
  io.safe(file);
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) return null;
  if (!st.isFile() || (st.mode & 0o077) || st.size > 1024) throw Error('CC Care ACP 环境设置无法核对。');
  const data = cfg.readJSON(file);
  if (data.schema !== 1 || !Object.hasOwn(data, 'environment')) throw Error('CC Care ACP 环境设置无效。');
  return data.environment === null ? null : cfg.name(data.environment);
}
function environments() {
  const records = require('./active-environment.cjs').list();
  const active = new Set(records.filter(r => r.state === 'active').map(r => r.environment));
  return require('./environments.cjs').list().filter(r => r.state === 'configured' && r.claudeBackend === 'container').flatMap(r => {
    try {
      const c = cfg.load(r.environment);
      if (c.name === r.environment && c.mode === 'guarded') {
        return [{ environment: c.name, label: r.label, active: active.has(c.name) }];
      }
    } catch {}
    return [];
  });
}
async function inventory() {
  const selected = preference();
  const rows = environments();
  const running = rows.filter(row => row.active);
  const target = selected || (running.length === 1 ? running[0].environment : null);
  let readiness;
  if (!rows.length) readiness = 'setup';
  else if (!selected && running.length > 1) readiness = 'choose-environment';
  else if (!target) readiness = 'protection';
  else {
    try {
      await ready(selected || select());
      readiness = 'ready';
    } catch (error) {
      const kind = error.acp?.data?._meta?.cindy?.kind;
      readiness = kind === 'auth-required' ? 'login' : kind === 'network-error' ? 'protection' : 'unavailable';
    }
  }
  return { selected, environments: rows, target, readiness };
}
function setPreference(value) {
  const selected = value === '--auto' ? null : cfg.name(value);
  if (selected !== null && !environments().some(r => r.environment === selected)) {
    throw Error('请选择已经配置的 CC Care 隔离容器环境。');
  }
  const file = preferencesFile();
  io.safe(file);
  cfg.writeJSON(file, { schema: 1, environment: selected });
  return inventory();
}

function failure(message, code = -32603, kind) {
  return Object.assign(new Error(message), { acp: { code, message, ...(kind && { data: { _meta: { cindy: { kind } } } }) } });
}

async function ready(name) {
  let c;
  try {
    c = cfg.load(name);
    if (c.name !== name || require('./tool-exits.cjs').is(name) || c.mode !== 'guarded' || require('./strict-container.cjs').backend(name) !== 'container') throw Error();
  } catch {
    throw failure('请选择配置了 Guard 的 CC Care 隔离容器环境。');
  }
  const result = await require('./guard.cjs').status(c).catch(() => null);
  if (result?.state !== 'ready' || !(Date.now() < result.expiresAt)) {
    throw failure('CC Care Guard 尚未通过出口检查。请在 CC Care 恢复保护后重试。', -32001, 'network-error');
  }
  let account;
  try { account = require('./accounts.cjs').observe(c); } catch {}
  if (!account?.loggedIn || !account.email || !account.orgId) {
    throw failure('请在 CC Care 为目标环境完成 Claude 订阅登录。', -32000, 'auth-required');
  }
  return {
    ...c,
    account: cfg.hash(JSON.stringify([c.configDir, account.email.normalize('NFC').trim().toLowerCase(), account.orgId]))
  };
}

function select() {
  const pinned = preference();
  if (pinned) return pinned;
  const records = require('./active-environment.cjs').list();
  const live = records.filter(r => r.state === 'active' && !require('./tool-exits.cjs').is(r.environment));
  if (records.some(r => r.state === 'invalid') || live.length !== 1) {
    throw failure('请在 CC Care 启动一个隔离容器环境。多个环境同时运行时，请在 CC Care 插件设置里选定环境，或为 ACP 入口指定 --env。', -32001, 'network-error');
  }
  return live[0].environment;
}

function recordPath(id) {
  if (typeof id !== 'string' || !UUID.test(id)) throw failure('ACP 会话标识无效。', -32602);
  return path.join(cfg.home(), 'acp-sessions', id + '.json');
}
function readRecord(id) {
  const file = recordPath(id);
  try {
    io.safe(file);
    const info = fs.lstatSync(file);
    if (!info.isFile() || (info.mode & 0o077) || info.size > 8192) throw Error();
    const record = cfg.readJSON(file);
    if (record.schema !== 1 || !path.isAbsolute(record.cwd) || cfg.name(record.environment) !== record.environment ||
        typeof record.resumable !== 'boolean' || !/^[a-f0-9]{64}$/.test(record.account) ||
        (record.model !== undefined && !validModel(record.model))) throw Error();
    return record;
  } catch {
    throw failure('该会话没有可核对的 CC Care ACP 记录。请选择原引擎或新建任务。', -32602);
  }
}
function writeRecord(id, { cwd, environment, resumable, account, model }) {
  const file = recordPath(id);
  io.mkdir(path.dirname(file));
  io.safe(file);
  cfg.writeJSON(file, { schema: 1, cwd, environment, resumable, account, model });
}

function claimTurn(id) {
  const file = recordPath(id) + '.running';
  const { withLock } = require('./environment-sessions.cjs');
  const { birth } = require('./region.cjs');
  return withLock(() => {
    io.safe(file);
    const ownBirth = birth(process.pid);
    if (!ownBirth) throw failure('无法核对当前 ACP 进程。');
    if (fs.existsSync(file)) {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || (stat.mode & 0o077) || stat.size > 1024) throw failure('ACP 会话占用记录异常。');
      const owner = cfg.readJSON(file);
      if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0 || typeof owner.birth !== 'string' || !owner.birth) {
        throw failure('ACP 会话占用记录异常。');
      }
      let alive = true;
      try { process.kill(owner.pid, 0); } catch (e) { if (e.code === 'ESRCH') alive = false; }
      if (alive) {
        const actual = birth(owner.pid);
        if (!actual || actual.startsWith('proc-start:') !== owner.birth.startsWith('proc-start:')) {
          throw failure('无法确认会话的原运行进程已经结束。');
        }
        if (actual === owner.birth) throw failure('这个 CC Care 会话正在另一窗口运行。');
      }
    }
    cfg.writeJSON(file, { pid: process.pid, birth: ownBirth });
    return () => withLock(() => io.unlink(file));
  });
}

function workspace(value, c) {
  try {
    if (typeof value !== 'string' || !path.isAbsolute(value)) throw Error();
    const cwd = fs.realpathSync(value);
    const data = fs.realpathSync(cfg.home());
    if (cwd === data || cwd.startsWith(data + path.sep)) throw Error();
    if (!fs.statSync(cwd).isDirectory() || require('./strict-container.cjs').forbiddenMount(cwd, c.name) ||
        require('./host-exec-files.cjs').isUnsafeProjectRoot(cwd).unsafe) throw Error();
    return cwd;
  } catch {
    throw failure('请在 ADE 中选择可共享的项目目录。', -32602);
  }
}

function transcriptExists(c, id, cwd) {
  // Claude stores its JSONL inside the env-owned config directory, which the
  // container mounts at its own home. Never open the transcript on the host.
  const root = path.join(c.configDir, 'projects');
  const key = cwd.replace(/[^a-zA-Z0-9]/g, '-');
  const prefix = key.slice(0, 200);
  try {
    io.safe(root);
    const candidates = key.length <= 200 ? [key] : fs.readdirSync(root).filter(
      name => name === prefix || name.startsWith(prefix + '-')
    );
    let matches = 0;
    for (const name of candidates) {
      const file = path.join(root, name, id + '.jsonl');
      io.safe(file);
      const info = fs.lstatSync(file, { throwIfNoEntry: false });
      if (info?.isFile() && info.size > 0) matches++;
    }
    return matches === 1;
  } catch { return false; }
}

function start(cwd, environment, args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(NODE_OPTIONS|NODE_PATH|ANTHROPIC_.*|CINDY_HOST_MODEL_.*|CLAUDE_CODE_ENTRYPOINT|CLAUDE_AGENT_SDK_VERSION|CAC_CLIENT)$/i.test(key)) delete env[key];
  }
  return spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'cac.cjs'), 'acp-worker', '--env', environment, '--', ...args],
    { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
}

function lines(stream, onLine, onError) {
  let chunks = [], size = 0, stopped = false;
  stream.on('data', buffer => {
    if (stopped) return;
    for (let at = 0; at < buffer.length;) {
      const end = buffer.indexOf(10, at);
      const piece = buffer.subarray(at, end < 0 ? buffer.length : end);
      size += piece.length;
      if (size > LIMIT) { stopped = true; chunks = []; onError(); return; }
      if (piece.length) chunks.push(piece);
      if (end < 0) return;
      const line = Buffer.concat(chunks, size).toString('utf8').trim();
      chunks = []; size = 0; at = end + 1;
      if (line) onLine(line);
    }
  });
}

function send(stream, value) {
  if (stream.writable && !stream.destroyed) stream.write(JSON.stringify(value) + '\n');
}

function promptContent(blocks) {
  if (!Array.isArray(blocks) || !blocks.length || blocks.length > 64) throw failure('没有可发送的消息。', -32602);
  let bytes = 0, images = 0, hasContent = false;
  const content = blocks.map(block => {
    if (block?.type === 'text' && typeof block.text === 'string') {
      hasContent ||= Boolean(block.text.trim());
      bytes += Buffer.byteLength(block.text);
      return { type: 'text', text: block.text };
    }
    if (block?.type !== 'image' || !['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(block.mimeType) ||
        typeof block.data !== 'string' || block.data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(block.data)) {
      throw failure('CC Care ACP 支持文字和直接附加的 JPEG、PNG、GIF 或 WebP 图片。', -32602);
    }
    hasContent = true;
    images++;
    bytes += block.data.length;
    return { type: 'image', source: { type: 'base64', media_type: block.mimeType, data: block.data } };
  });
  if (!hasContent || images > 4 || bytes > (images ? 6 * 1024 * 1024 : 256 * 1024)) throw failure('消息为空或超出 ACP 消息大小限制。', -32602);
  return content.length === 1 && content[0].type === 'text' ? content[0].text : content;
}

function toolKind(tool) {
  if (tool === 'Bash') return 'execute';
  if (['Read', 'Glob', 'Grep'].includes(tool)) return tool === 'Read' ? 'read' : 'search';
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) return 'edit';
  return 'other';
}

async function runTurn(session, content, state, notify, permissions, spawnTurn) {
  const { id, cwd, environment, resumable } = session;
  const child = spawnTurn(cwd, environment, [...FLAGS, ...(session.model === 'default' ? [] : ['--model', session.model]), resumable ? '--resume' : '--session-id', id]);
  const pending = new Map(), toolCalls = new Set();
  let initialized = false, confirmed = false, result, error, sentText = false, stderr = '';
  let timer;
  function stop(message) {
    error ||= message;
    child.stdin.destroy();
    child.kill('SIGTERM');
  }
  state.stop = () => stop(null);
  function clearApproval(requestId, status = 'failed') {
    const item = pending.get(requestId);
    if (!item) return;
    pending.delete(requestId);
    permissions.delete(item.rpcId);
    notify({ sessionUpdate: 'tool_call_update', toolCallId: item.toolCallId, status });
  }
  function publishText(content) {
    if (typeof content !== 'string' || !content) return;
    sentText = true;
    notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: content } });
  }
  child.stdin.on('error', () => stop('Claude 的输入连接已断开。'));
  child.stderr.on('data', data => { if (stderr.length < 2048) stderr += data.toString('utf8').slice(0, 2048); });
  lines(child.stdout, line => {
    if (state.cancelled || error) return;
    let e;
    try { e = JSON.parse(line); } catch { stop('Claude 返回了无法识别的流式消息。'); return; }
    if (!e || (e.session_id && e.session_id !== id)) { stop('Claude 返回了不同的会话标识，已结束本轮。'); return; }
    if (e.type === 'control_response') {
      if (initialized || e.response?.request_id !== INIT || e.response.subtype !== 'success') {
        stop('Claude 未确认逐项工具审批协议。'); return;
      }
      clearTimeout(timer);
      initialized = true;
      send(child.stdin, { type: 'user', session_id: id, parent_tool_use_id: null, message: { role: 'user', content } });
    } else if (e.type === 'control_request') {
      const requestId = e.request_id;
      const { subtype, tool_name: tool, input, tool_use_id: toolUseId } = e.request || {};
      if (!initialized || result || typeof requestId !== 'string' || !requestId || requestId.length > 256 || pending.has(requestId)) {
        stop('Claude 的工具审批请求格式无效。'); return;
      }
      const answer = response => send(child.stdin, { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
      if (subtype !== 'can_use_tool') {
        send(child.stdin, { type: 'control_response', response: { subtype: 'error', request_id: requestId, error: 'Unsupported control request' } });
        return;
      }
      const deny = () => answer({ behavior: 'deny', message: 'The ACP client did not approve this tool call.' });
      if (!/^[\w.-]{1,128}$/.test(tool ?? '') || !input || typeof input !== 'object' || Array.isArray(input) ||
          Buffer.byteLength(JSON.stringify(input)) > 64 * 1024 || pending.size >= 16) { deny(); return; }
      const rpcId = 'permission-' + randomUUID();
      const toolCallId = typeof toolUseId === 'string' && toolUseId ? toolUseId : rpcId;
      const toolCall = { toolCallId, title: tool, kind: toolKind(tool), status: 'pending', rawInput: input };
      pending.set(requestId, { rpcId, toolCallId });
      permissions.set(rpcId, response => {
        if (state.cancelled || error || !pending.has(requestId)) return;
        const choice = response?.outcome;
        const allowed = choice?.outcome === 'selected' && choice.optionId === 'allow-once';
        if (allowed) answer({ behavior: 'allow', updatedInput: input });
        else deny();
        clearApproval(requestId, allowed ? 'in_progress' : 'failed');
      });
      notify({ sessionUpdate: toolCalls.has(toolCallId) ? 'tool_call_update' : 'tool_call', ...toolCall });
      toolCalls.add(toolCallId);
      state.send({ id: rpcId, method: 'session/request_permission', params: { sessionId: id, toolCall, options: [
        { optionId: 'allow-once', name: '允许一次', kind: 'allow_once' },
        { optionId: 'reject-once', name: '拒绝', kind: 'reject_once' }
      ] } });
    } else if (e.type === 'control_cancel_request') {
      clearApproval(e.request_id);
    } else if (e.type === 'system' && e.subtype === 'init') {
      if (!initialized || e.session_id !== id) stop('Claude 未确认目标 CC Care 会话。');
      else confirmed = true;
    } else if (e.type === 'stream_event' && confirmed && !e.parent_tool_use_id && e.event?.type === 'content_block_delta' && e.event.delta?.type === 'text_delta') {
      publishText(e.event.delta.text);
    } else if (e.type === 'assistant' && confirmed) {
      for (const item of Array.isArray(e.message?.content) ? e.message.content : []) {
        if (item.type !== 'tool_use' || typeof item.id !== 'string' || typeof item.name !== 'string' || toolCalls.has(item.id)) continue;
        toolCalls.add(item.id);
        notify({ sessionUpdate: 'tool_call', toolCallId: item.id, title: item.name, kind: toolKind(item.name), status: 'in_progress' });
      }
    } else if (e.type === 'user' && confirmed) {
      for (const item of Array.isArray(e.message?.content) ? e.message.content : []) {
        if (item.type === 'tool_result' && toolCalls.has(item.tool_use_id)) {
          notify({ sessionUpdate: 'tool_call_update', toolCallId: item.tool_use_id, status: item.is_error ? 'failed' : 'completed' });
        }
      }
    } else if (e.type === 'result' && !result) {
      result = e;
      if (!e.is_error && !sentText && confirmed) publishText(e.result);
      child.stdin.end();
    }
  }, () => stop('Claude 的输出消息超过大小限制。'));
  timer = setTimeout(() => stop('Claude 启动超时，请检查容器和 Guard。'), 180000);
  timer.unref();
  const code = await new Promise(resolve => {
    child.once('error', () => { error ||= '无法启动 CC Care 容器进程。'; });
    child.once('close', resolve);
    send(child.stdin, { type: 'control_request', request_id: INIT, request: { subtype: 'initialize', hooks: {} } });
  });
  clearTimeout(timer);
  for (const id of pending.keys()) clearApproval(id);
  if (state.cancelled) return { stopReason: 'cancelled' };
  if (/检查 Guard 保护|Guard has no fresh validated route/.test(stderr)) throw failure('CC Care Guard 未就绪，请恢复保护后重试。', -32001, 'network-error');
  if (/校验 Claude 程序/.test(stderr)) throw failure('请在 CC Care 下载并校验隔离容器的 Claude 程序。');
  if (/唤醒内置虚拟机|检查容器运行时|检查容器镜像/.test(stderr)) throw failure('CC Care 容器未就绪，请在 CC Care 检查内置虚拟机和镜像。');
  if (error || code !== 0 || !confirmed || result?.subtype !== 'success' || result?.is_error) {
    const upstream = [stderr, result?.result, ...(Array.isArray(result?.errors) ? result.errors.slice(0, 8) : [])];
    if (!error && session.model !== 'default' && upstream.some(message =>
      typeof message === 'string' && /model[_ ]not[_ ]found|model.{0,120}(?:not available|not supported|no access|does not exist)|(?:access to|unsupported|invalid|unknown) (?:this |the )?model/i.test(message)
    )) {
      throw failure('当前 Claude 账号或程序版本无法使用所选模型。请在聊天框下方选择其他 CC Care 模型。');
    }
    throw failure(error || 'Claude 未完成本轮。请在 CC Care 检查环境、登录状态和保护后再试。');
  }
  return { stopReason: 'end_turn' };
}

async function serve({ environment, input = process.stdin, output = process.stdout, deps = {} } = {}) {
  const sessions = new Map(), permissions = new Map(), jobs = new Set(), requestIds = new Set();
  let initialized = false, shuttingDown = false;
  const sendFrame = value => send(output, { jsonrpc: '2.0', ...value });
  const check = deps.ready || ready;
  const resolveWorkspace = deps.workspace || workspace;
  const read = deps.readRecord || readRecord;
  const save = deps.writeRecord || writeRecord;
  const hasTranscript = deps.transcriptExists || transcriptExists;
  const claim = deps.claimTurn || claimTurn;

  async function request(method, p) {
    if (method === 'initialize') {
      if (initialized || !Number.isInteger(p.protocolVersion) || p.protocolVersion < 1) throw failure('ACP 协议版本无效。', -32602);
      initialized = true;
      return { protocolVersion: 1, agentInfo: { name: 'cc-care', title: 'CC Care', version: require('../package.json').version },
        agentCapabilities: { loadSession: false, promptCapabilities: { image: true }, sessionCapabilities: { resume: {} } }, authMethods: [] };
    }
    if (!initialized) throw failure('请先初始化 ACP。', -32600);
    if (method === 'session/new' || method === 'session/resume') {
      if (p._meta?.cindy?.hostToolsOnly || p.mcpServers?.some?.(m => m?.name === 'cindy_exec')) {
        throw failure('CC Care ACP 当前仅支持本机项目。', -32602);
      }
      if (sessions.size >= 64) throw failure('此连接中的 ACP 会话过多，请新开一个窗口。');
      const fresh = method === 'session/new';
      const id = fresh ? randomUUID() : p.sessionId;
      if (sessions.has(id)) throw failure('会话已打开。', -32602);
      const previous = fresh ? null : read(id);
      const target = environment || previous?.environment || (deps.select || select)();
      const c = await check(target);
      const cwd = resolveWorkspace(p.cwd, c);
      if (previous && (previous.environment !== target || previous.cwd !== cwd || previous.account !== c.account ||
          (previous.resumable && !hasTranscript(c, id, cwd)))) {
        throw failure('无法核对原会话的 CC Care 环境、项目或历史记录。', -32602);
      }
      const resumable = previous && hasTranscript(c, id, cwd);
      const session = { id, cwd, environment: target, resumable: Boolean(resumable), account: c.account, model: previous?.model || 'default' };
      if (fresh) save(id, session);
      sessions.set(id, session);
      const configOptions = modelOptions(session.model).options;
      return fresh ? { sessionId: id, configOptions } : { configOptions };
    }
    if (!['session/prompt', 'session/cancel', 'session/set_config_option'].includes(method)) throw failure('此 ACP 入口不支持该操作。', -32601);
    const session = sessions.get(p.sessionId);
    if (method === 'session/cancel') {
      if (session?.turn) { session.turn.cancelled = true; session.turn.stop?.(); }
      return {};
    }
    if (!session || session.turn) throw failure('请打开会话，并等待上一轮结束。', -32602);
    if (method === 'session/set_config_option') {
      const { allowed } = modelOptions(session.model);
      let selected;
      try { selected = validateSetConfigOption(p, allowed); }
      catch { throw failure('请选择列表中明确提供的 Claude 模型。', -32602); }
      // Persist the selection together with the session's original ownership.
      // An invalid/deleted record is never recreated by a model change.
      const release = claim(session.id);
      try {
        const previous = read(session.id);
        save(session.id, { ...previous, model: selected.value });
        session.model = selected.value;
      } finally { release(); }
      return { configOptions: modelOptions(session.model).options };
    }
    const content = promptContent(p.prompt);
    const state = session.turn = { cancelled: false, send: sendFrame };
    let release;
    try {
      const c = await check(session.environment);
      if (state.cancelled || shuttingDown) return { stopReason: 'cancelled' };
      if (c.account !== session.account) throw failure('这个会话的 Claude 账号已变化，请恢复原账号或新建任务。', -32602);
      if (p._meta?.permissionGate?.scope) throw failure('当前入口不支持 Cindy 受限渠道的逐工具权限闸。', -32602);
      release = claim(session.id);
      const saved = read(session.id);
      if (!saved || saved.environment !== session.environment || saved.cwd !== session.cwd || saved.account !== session.account) {
        throw failure('无法核对原会话的 CC Care 环境、项目或账号。', -32602);
      }
      session.resumable ||= saved.resumable;
      session.model = saved.model || 'default';
      if (!session.resumable && hasTranscript(c, session.id, session.cwd)) {
        session.resumable = true;
        save(session.id, session);
      }
      if (session.resumable && !hasTranscript(c, session.id, session.cwd)) throw failure('原会话历史缺失，已拒绝重新创建。', -32602);
      const notify = update => sendFrame({ method: 'session/update', params: { sessionId: session.id, update } });
      try {
        const result = await runTurn(session, content, state, notify, permissions, deps.start || start);
        if (result.stopReason === 'end_turn' && !session.resumable) {
          session.resumable = true;
          save(session.id, session);
        }
        return result;
      } finally {
        if (!session.resumable && hasTranscript(c, session.id, session.cwd)) {
          session.resumable = true;
          save(session.id, session);
        }
      }
    } finally {
      try { release?.(); } finally { delete session.turn; }
    }
  }

  return new Promise(resolve => {
    const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
    function close() {
      if (shuttingDown) return;
      shuttingDown = true;
      input.pause();
      for (const { turn } of sessions.values()) if (turn) { turn.cancelled = true; turn.stop?.(); }
      Promise.allSettled([...jobs]).then(() => {
        for (const signal of signals) process.off(signal, close);
        output.off('error', close);
        resolve(0);
      });
    }
    for (const signal of signals) process.on(signal, close);
    input.once('end', close);
    input.once('error', close);
    output.on('error', close);
    lines(input, line => {
      if (shuttingDown) return;
      let message;
      try { message = JSON.parse(line); } catch { sendFrame({ id: null, error: { code: -32700, message: 'Invalid JSON' } }); return; }
      if (message?.jsonrpc !== '2.0') return;
      if (typeof message.method !== 'string') {
        if (Object.hasOwn(message, 'result') && !Object.hasOwn(message, 'error')) permissions.get(message.id)?.(message.result);
        return;
      }
      const id = message.id;
      const hasId = Object.hasOwn(message, 'id');
      if (!hasId && message.method !== 'session/cancel') return;
      if (hasId && !(Number.isSafeInteger(id) || (typeof id === 'string' && id.length > 0 && id.length <= 128))) {
        sendFrame({ id: null, error: { code: -32600, message: 'Invalid request identifier' } });
        return;
      }
      if (requestIds.has(id)) { close(); return; }
      if (jobs.size >= 64 && message.method !== 'session/cancel') {
        sendFrame({ id, error: { code: -32603, message: 'CC Care ACP 请求过多。' } });
        return;
      }
      if (hasId) requestIds.add(id);
      const job = request(message.method, message.params ?? {}).then(
        result => { if (hasId) sendFrame({ id, result }); },
        e => { if (hasId) sendFrame({ id, error: e.acp || { code: -32603, message: 'CC Care ACP 无法完成该操作。' } }); }
      ).finally(() => { requestIds.delete(id); jobs.delete(job); });
      jobs.add(job);
    }, close);
  });
}

async function run(args) {
  if (args.length === 1 && args[0] === 'version') {
    process.stdout.write(JSON.stringify({
      protocolVersion: 1, mode: 'managed',
      models: MODELS.map(({ value: id, name }) => ({ id, name }))
    }) + '\n');
    return 0;
  }
  if (process.platform !== 'darwin') throw Error('Managed CC Care ACP requires macOS.');
  if (args.length === 1 && args[0] === 'list') {
    process.stdout.write(JSON.stringify(await inventory()) + '\n');
    return 0;
  }
  if (args.length === 2 && args[0] === 'select') {
    process.stdout.write(JSON.stringify(await setPreference(args[1])) + '\n');
    return 0;
  }
  if (!args.length) return serve();
  if (args.length === 2 && args[0] === '--env') return serve({ environment: cfg.name(args[1]) });
  throw Error('Usage: cc-care-acp [--env NAME] | list | select NAME|--auto | version');
}

module.exports = { run, serve };
