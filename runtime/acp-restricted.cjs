'use strict';

// ACP v1 protocol boundary for an explicitly trusted local agent and disposable
// workspace. This is not OS filesystem/network confinement and never grants
// access to the managed CC Care runtime or its authentication state.
const { Transform } = require('node:stream');
const fs = require('node:fs');
const path = require('node:path');
const { sanitizeConfigOptions, validateSetConfigOption } = require('./acp-config-options.cjs');

const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_PENDING = 64;
const MAX_SESSIONS = 64;
const MAX_OPTIONS = 32;
const fail = () => { throw Error('Restricted ACP protocol policy violation'); };
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const own = (x, k) => Object.hasOwn(x, k);
const validId = x => Number.isSafeInteger(x) || (typeof x === 'string' && x.length > 0 && x.length <= 128);
const validSession = x => typeof x === 'string' && x.length > 0 && x.length <= 128;
function implementationInfo(info) {
  if (!object(info) || typeof info.name !== 'string' || typeof info.version !== 'string' ||
      !info.name.length || info.name.length > 128 || !info.version.length || info.version.length > 128) fail();
  return { name: info.name, version: info.version };
}
function textField(value, max = 4096) {
  if (typeof value !== 'string' || value.length > max) fail();
  return value;
}
function toolSummary(tool, requireTitle = false) {
  if (!object(tool) || !validSession(tool.toolCallId)) fail();
  const summary = { toolCallId: tool.toolCallId };
  if (requireTitle || tool.title !== undefined) summary.title = textField(tool.title);
  for (const key of ['kind', 'status']) if (tool[key] !== undefined) summary[key] = textField(tool[key], 64);
  // Do not expose paths, diff/terminal payloads, raw input/output or extension
  // metadata to the client through this text/status-only preview.
  return summary;
}
function updateSummary(update) {
  if (!object(update)) fail();
  const kind = update.sessionUpdate;
  if (['agent_message_chunk', 'agent_thought_chunk'].includes(kind)) {
    if (!object(update.content) || update.content.type !== 'text') fail();
    return { sessionUpdate: kind, content: { type: 'text', text: textField(update.content.text, MAX_FRAME_BYTES) } };
  }
  if (kind === 'plan') {
    if (!Array.isArray(update.entries) || update.entries.length > 256) fail();
    return { sessionUpdate: kind, entries: update.entries.map(entry => {
      if (!object(entry) || !['high','medium','low'].includes(entry.priority) ||
          !['pending','in_progress','completed'].includes(entry.status)) fail();
      return { content: textField(entry.content), priority: entry.priority, status: entry.status };
    }) };
  }
  if (['tool_call', 'tool_call_update'].includes(kind)) return {
    sessionUpdate: kind, ...toolSummary(update, kind === 'tool_call'),
  };
  fail();
}
function onlyKeys(x, keys) {
  if (!object(x) || Object.keys(x).some(k => !keys.includes(k))) fail();
}
function canonicalWorkspace(root, value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) fail();
  let real;
  try {
    real = fs.realpathSync(value);
    if (!fs.statSync(real).isDirectory()) fail();
  } catch { fail(); }
  const relative = path.relative(root, real);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) fail();
  return real;
}

function framed(handle, onComplete = () => {}) {
  const frame = Buffer.alloc(MAX_FRAME_BYTES);
  let bytes = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  function segment(part) {
    if (bytes + part.length > MAX_FRAME_BYTES) fail();
    part.copy(frame, bytes);
    bytes += part.length;
  }
  return new Transform({
    transform(chunk, _encoding, done) {
      try {
        let start = 0, end;
        while ((end = chunk.indexOf(10, start)) !== -1) {
          segment(chunk.subarray(start, end));
          if (!bytes) fail();
          const line = decoder.decode(frame.subarray(0, bytes));
          bytes = 0;
          const msg = handle(JSON.parse(line));
          if (msg !== null) {
            const out = Buffer.from(JSON.stringify(msg) + '\n');
            if (out.length > MAX_FRAME_BYTES + 1) fail();
            this.push(out);
          }
          start = end + 1;
        }
        segment(chunk.subarray(start));
        done();
      } catch { done(Error('Restricted ACP protocol policy violation')); }
    },
    flush(done) {
      if (bytes) return done(Error('Restricted ACP incomplete frame'));
      try { onComplete(); done(); }
      catch { done(Error('Restricted ACP protocol policy violation')); }
    }
  });
}

function restrictedBroker(root) {
  const incoming = new Map(), permissions = new Map(), sessions = new Map();
  let state = 'fresh';
  let frontendDisconnected = false;
  const request = (m, method, sessionId = null, selection = null) => {
    if (!own(m, 'id') || !validId(m.id) || incoming.has(m.id) || incoming.size >= MAX_PENDING) fail();
    incoming.set(m.id, { method, sessionId, selection });
  };
  const active = sessionId => {
    if (!validSession(sessionId) || !sessions.has(sessionId) || sessions.get(sessionId).prompt === null) fail();
    return sessions.get(sessionId);
  };
  function envelope(m) {
    if (!object(m) || m.jsonrpc !== '2.0') fail();
    if (own(m, 'method')) {
      onlyKeys(m, ['jsonrpc', 'id', 'method', 'params']);
      if (typeof m.method !== 'string' || !object(m.params)) fail();
      if (own(m, 'id') && !validId(m.id)) fail();
    } else {
      onlyKeys(m, ['jsonrpc', 'id', 'result', 'error']);
      if (!validId(m.id) || own(m, 'result') === own(m, 'error')) fail();
      if (own(m, 'error') && (!object(m.error) || !Number.isSafeInteger(m.error.code) || typeof m.error.message !== 'string')) fail();
    }
  }
  function fromClient(m) {
    envelope(m);
    if (!own(m, 'method')) {
      if (!permissions.has(m.id) || !own(m, 'result')) fail();
      const pending = permissions.get(m.id);
      if (active(pending.sessionId).cancelled) fail();
      onlyKeys(m.result, ['outcome']);
      const outcome = m.result.outcome;
      if (!object(outcome)) fail();
      if (outcome.outcome === 'selected') {
        onlyKeys(outcome, ['outcome', 'optionId']);
        if (!pending.options.has(outcome.optionId)) fail();
      } else if (outcome.outcome === 'cancelled') {
        onlyKeys(outcome, ['outcome']);
      } else fail();
      permissions.delete(m.id);
      return m;
    }
    const p = m.params;
    if (m.method === 'initialize') {
      if (state !== 'fresh' || p.protocolVersion !== 1) fail();
      request(m, 'initialize');
      state = 'initializing';
      // The broker expressly grants no client filesystem/terminal/MCP tools.
      m.params = { protocolVersion: 1, clientCapabilities: {} };
      if (p.clientInfo !== undefined) m.params.clientInfo = implementationInfo(p.clientInfo);
      return m;
    }
    if (state !== 'ready') fail();
    if (m.method === 'session/new') {
      onlyKeys(p, ['cwd', 'mcpServers', '_meta', 'additionalDirectories']);
      if (!Array.isArray(p.mcpServers) || p.mcpServers.length !== 0 ||
          (p.additionalDirectories !== undefined && (!Array.isArray(p.additionalDirectories) || p.additionalDirectories.length))) fail();
      const cwd = canonicalWorkspace(root, p.cwd);
      if (sessions.size + Array.from(incoming.values()).filter(v => v.method === 'session/new').length >= MAX_SESSIONS) fail();
      request(m, m.method);
      m.params = { cwd, mcpServers: [] };
      return m;
    }
    if (m.method === 'session/prompt') {
      onlyKeys(p, ['sessionId', 'prompt', '_meta']);
      if (!validSession(p.sessionId) || !sessions.has(p.sessionId) || sessions.get(p.sessionId).prompt !== null ||
          sessions.get(p.sessionId).configPending || !Array.isArray(p.prompt) || !p.prompt.length || p.prompt.length > 256) fail();
      // Narrow first slice: no resource/URI/path-bearing prompt extensions.
      for (const item of p.prompt) {
        onlyKeys(item, ['type', 'text']);
        if (item.type !== 'text' || typeof item.text !== 'string') fail();
      }
      request(m, m.method, p.sessionId);
      sessions.get(p.sessionId).prompt = m.id;
      sessions.get(p.sessionId).cancelled = false;
      m.params = { sessionId: p.sessionId, prompt: p.prompt };
      return m;
    }
    if (m.method === 'session/set_config_option') {
      const session = sessions.get(p.sessionId);
      if (!session || session.prompt !== null || session.configPending) fail();
      const selection = validateSetConfigOption(p, session.configAllowed);
      request(m, m.method, p.sessionId, selection);
      session.configPending = true;
      m.params = selection;
      return m;
    }
    if (m.method === 'session/cancel') {
      onlyKeys(p, ['sessionId', '_meta']);
      if (own(m, 'id')) fail(); // ACP v1 cancel is a notification.
      const session = active(p.sessionId);
      if (session.cancelled) fail();
      session.cancelled = true;
      // A cancelled prompt must not receive a later tool approval.
      for (const [id, pending] of permissions) if (pending.sessionId === p.sessionId) permissions.delete(id);
      m.params = { sessionId: p.sessionId };
      return m;
    }
    fail();
  }
  function fromAgent(m) {
    envelope(m);
    if (!own(m, 'method')) {
      if (!incoming.has(m.id)) fail();
      if (own(m, 'error')) {
        // Forward only bounded standard error information to the requesting
        // client. Never expose backend-supplied arbitrary data or log it.
        m.error = { code: m.error.code, message: textField(m.error.message, 4096) };
      }
      const pending = incoming.get(m.id);
      incoming.delete(m.id);
      if (pending.method === 'initialize') {
        if (own(m, 'error')) { state = 'failed'; return m; }
        if (!object(m.result) || m.result.protocolVersion !== 1) fail();
        state = 'ready';
        // Do not advertise unsupported history, auth, non-text or MCP features.
        const result = { protocolVersion: 1, agentCapabilities: {
          loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false },
        }, authMethods: [] };
        if (m.result.agentInfo !== undefined) result.agentInfo = implementationInfo(m.result.agentInfo);
        m.result = result;
      } else if (pending.method === 'session/new' && own(m, 'result')) {
        if (!object(m.result) || !validSession(m.result.sessionId) || sessions.has(m.result.sessionId)) fail();
        const { options, allowed } = sanitizeConfigOptions(m.result.configOptions);
        sessions.set(m.result.sessionId, { prompt: null, cancelled: false, configAllowed: allowed, configPending: false });
        m.result = { sessionId: m.result.sessionId, ...(options.length ? { configOptions: options } : {}) };
      } else if (pending.method === 'session/set_config_option') {
        const session = sessions.get(pending.sessionId);
        if (!session?.configPending || session.prompt !== null) fail();
        session.configPending = false;
        if (own(m, 'result')) {
          if (!object(m.result)) fail();
          const { options, allowed } = sanitizeConfigOptions(m.result.configOptions);
          const selected = options.find(o => o.id === pending.selection.configId);
          // A backend's success must describe the exact selected value.
          // No silently accepting a different model/effort/speed selection.
          if (!selected || selected.currentValue !== pending.selection.value) fail();
          session.configAllowed = allowed;
          m.result = { configOptions: options };
        }
      } else if (pending.method === 'session/prompt') {
        const session = active(pending.sessionId);
        if (session.prompt !== m.id || Array.from(permissions.values()).some(p => p.sessionId === pending.sessionId)) fail();
        if (own(m, 'result') && (!object(m.result) || !['end_turn','max_tokens','max_turn_requests','refusal','cancelled'].includes(m.result.stopReason))) fail();
        session.prompt = null;
        session.cancelled = false;
        if (own(m, 'result')) m.result = { stopReason: m.result.stopReason };
      }
      return m;
    }
    // Known optional status-only notices from the maintained adapter carry
    // no authorization. Drop rather than exposing unsupported auth/config UI.
    if (!own(m, 'id') && ['_auth/status_update','auth/status_update'].includes(m.method) &&
        ['initializing','ready'].includes(state)) return null;
    if (state !== 'ready') fail();
    const p = m.params;
    if (!own(m, 'id') && m.method === 'session/update' && object(p.update) &&
        ['available_commands_update','usage_update'].includes(p.update.sessionUpdate) &&
        validSession(p.sessionId) && (sessions.has(p.sessionId) ||
          Array.from(incoming.values()).some(pending => pending.method === 'session/new'))) return null;
    if (!own(m, 'id') && m.method === 'session/update' && object(p.update) &&
        p.update.sessionUpdate === 'config_option_update' && validSession(p.sessionId)) {
      const session = sessions.get(p.sessionId);
      // Do not grant options before a new session's ID has been established.
      if (!session) {
        if (Array.from(incoming.values()).some(pending => pending.method === 'session/new')) return null;
        fail();
      }
      if (!Array.isArray(p.update.configOptions)) fail();
      const { options, allowed } = sanitizeConfigOptions(p.update.configOptions);
      session.configAllowed = allowed;
      m.params = { sessionId: p.sessionId, update: { sessionUpdate: 'config_option_update', configOptions: options } };
      return m;
    }
    const session = active(p.sessionId);
    if (m.method === 'session/update') {
      if (own(m, 'id')) fail();
      m.params = { sessionId: p.sessionId, update: updateSummary(p.update) };
      return m;
    }
    if (m.method === 'session/request_permission') {
      if (session.cancelled || !own(m, 'id') || permissions.has(m.id) || permissions.size >= MAX_PENDING ||
          !object(p.toolCall) || !Array.isArray(p.options) || p.options.length === 0 || p.options.length > MAX_OPTIONS) fail();
      const seen = new Set(), options = new Set();
      // No persistent approval grants in this restricted preview.
      for (const option of p.options) {
        if (!object(option) || typeof option.optionId !== 'string' || !option.optionId.length ||
            option.optionId.length > 128 || seen.has(option.optionId) || typeof option.name !== 'string' ||
            !option.name.length || option.name.length > 256 ||
            !['allow_once','reject_once','allow_always','reject_always'].includes(option.kind)) fail();
        seen.add(option.optionId);
        if (['allow_once', 'reject_once'].includes(option.kind)) options.add(option.optionId);
      }
      if (!options.size) fail();
      m.params = { sessionId: p.sessionId, toolCall: toolSummary(p.toolCall, true),
        options: p.options.filter(option => options.has(option.optionId)).map(({ optionId, name, kind }) => ({ optionId, name, kind })) };
      permissions.set(m.id, { sessionId: p.sessionId, options });
      return m;
    }
    // fs/*, terminal/*, MCP callbacks, auth and all unrecognized methods deny.
    fail();
  }
  const markFrontendDisconnected = () => { frontendDisconnected = true; };
  const completeBackend = () => {
    // A clean backend exit is not a successful RPC response. If the
    // frontend explicitly ended stdin first, it abandoned any pending turn;
    // otherwise pending requests/permissions at EOF fail closed.
    if (!frontendDisconnected && (incoming.size || permissions.size)) fail();
  };
  return {
    client: framed(fromClient, markFrontendDisconnected),
    agent: framed(fromAgent, completeBackend),
    markFrontendDisconnected,
  };
}

module.exports = { restrictedBroker, canonicalWorkspace, MAX_FRAME_BYTES };
