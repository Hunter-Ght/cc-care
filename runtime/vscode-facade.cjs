'use strict';
const crypto = require('node:crypto');
// A facade only for the private Claude module. Never overwrite VSCode's exports.
function overlay(real, values, writable = false) {
  return new Proxy(Object.create(null), {
    get: (_t, key) => { if (Object.hasOwn(values, key)) return values[key]; const value = Reflect.get(real, key); return writable && typeof value === 'function' ? value.bind(real) : value; },
    has: (_t, key) => Object.hasOwn(values, key) || key in real,
    ownKeys: () => [...new Set([...Reflect.ownKeys(real), ...Reflect.ownKeys(values)])],
    getOwnPropertyDescriptor: (_t, key) => key in real || Object.hasOwn(values, key) ? { configurable: true, enumerable: true, value: Object.hasOwn(values, key) ? values[key] : Reflect.get(real, key) } : undefined,
    set: (_t, key, value) => { if (writable && !Object.hasOwn(values, key)) return Reflect.set(real, key, value); throw Error('CAC extension API facade is read-only'); }
  });
}
function blockDefaultWebviewNavigation() {
  // React/vendor listeners still receive the event and can send their existing
  // open_url request. Only Chromium's default anchor/form navigation is refused.
  // This also catches links rendered dynamically after the initial HTML load.
  const anchor = (event, stopHost) => {
    const chain = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    for (const node of chain) {
      const element = node?.closest?.('a[href],area[href]') || node?.parentElement?.closest?.('a[href],area[href]');
      if (!element) continue;
      const href = String(element.getAttribute('href') || '').trim();
      if (href && !href.startsWith('#')) {
        event.preventDefault();
        // VSCode's window-bubble link handler sends did-click-link even when
        // defaultPrevented is true. Stop before it, after React root handlers.
        if (stopHost) event.stopPropagation();
      }
      return;
    }
  };
  for (const kind of ['click', 'auxclick', 'contextmenu']) {
    document.addEventListener(kind, event => anchor(event, false), true);
    document.addEventListener(kind, event => anchor(event, true), false);
  }
  document.addEventListener('submit', event => event.preventDefault(), true);
}
function observePanelBootstrap(token, policy) {
  // Report from the real Claude renderer when vendor code first acquires the
  // VSCode bridge. Do not acquire it early or change its one-call semantics.
  const original = globalThis.acquireVsCodeApi;
  if (typeof original !== 'function') throw Error('VSCode webview bridge unavailable');
  globalThis.acquireVsCodeApi = function(...args) {
    const api = Reflect.apply(original, this, args);
    const verified = globalThis.__CAC_REGION_PROTECTION__;
    const options = Intl.DateTimeFormat().resolvedOptions();
    if (!verified?.ready || !verified.webRTCDisabled || options.timeZone !== policy.timeZone || navigator.language !== policy.locale) throw Error('Claude panel protection changed');
    api.postMessage({ kind: 'cccare-private-panel-proof', token, timezone: options.timeZone, locale: options.locale,
      language: navigator.language, languages: [...navigator.languages], webRTCDisabled: verified.webRTCDisabled,
      preciseLocation: verified.preciseLocation });
    return api;
  };
}
function panelProof(message, token, policy) {
  if (!token || message?.kind !== 'cccare-private-panel-proof' || message.token !== token ||
      message.timezone !== new Intl.DateTimeFormat('en-US', { timeZone: policy.timeZone }).resolvedOptions().timeZone ||
      message.locale !== policy.locale || message.language !== policy.locale ||
      JSON.stringify(message.languages) !== JSON.stringify(policy.languages) || message.webRTCDisabled !== true || message.preciseLocation !== 'denied') return null;
  return { measuredAt: new Date().toISOString(), timezone: message.timezone, locale: message.locale,
    language: message.language, languages: [...message.languages], webRTCDisabled: true, preciseLocation: 'denied',
    scope: 'claude-webview-bootstrap', vendorBridgeAcquired: true, authenticatedRequestsTested: false, wholeEditorIsolated: false };
}
function hardenHtml(html, cspSource, regionPolicy=null, proofToken=null) {
  if (!/<head(?:\s[^>]*)?>/i.test(html) || !/Content-Security-Policy/i.test(html)) throw Error('CAC refuses a webview without an explicit CSP and head');
  const sources = String(cspSource || '').split(/\s+/).filter(Boolean);
  if (!sources.length || sources.some(x => x !== "'self'" && x !== 'https://*.vscode-cdn.net' && !/^vscode-webview:\/\/[a-z0-9-]+$/i.test(x))) throw Error('Invalid or unsupported local VSCode webview CSP source');
  // Additional policies intersect with the vendor CSP; do not weaken scripts/styles.
  const csp = `connect-src 'none'; img-src ${sources.join(' ')} data: blob:; media-src ${sources.join(' ')} data: blob:;${regionPolicy ? " worker-src 'none'; frame-src 'none'; child-src 'none';" : ''}`;
  const policies = [...html.matchAll(/<meta\b(?=[^>]*\bhttp-equiv\s*=\s*["']Content-Security-Policy["'])[^>]*>/ig)];
  const nonces = policies.map(match => [...match[0].matchAll(/'nonce-([a-z0-9+/_=-]+)'/ig)].map(value => value[1]));
  const nonce = nonces[0]?.find(value => nonces.every(values => values.includes(value)));
  if (!nonce) throw Error('CAC refuses a webview without a supported shared CSP nonce for navigation protection');
  const last = policies.at(-1); const offset = last.index + last[0].length;
  const guarded = html.slice(0, offset) + `\n<script nonce="${nonce}">(${blockDefaultWebviewNavigation.toString()})();</script>` + html.slice(offset);
  const prepared=guarded.replace(/<head(?:\s[^>]*)?>/i, head => `${head}\n<meta http-equiv="Content-Security-Policy" content="${csp}">`);
  if(!regionPolicy)return prepared;
  // Vendor scripts never exist in the initial document. A failed bootstrap
  // leaves a local error screen rather than letting the parser run them anyway.
  const policy=require('./region-hook.cjs').parsePolicy(JSON.stringify(regionPolicy));
  const literal=value=>JSON.stringify(value).replaceAll('<','\\u003c');
  const bootstrap=require('./region-hook.cjs').browserBootstrap.toString();
  if(proofToken!==null&&!/^[a-f0-9]{48}$/.test(proofToken))throw Error('Invalid panel proof token');
  const observe=proofToken?`(${observePanelBootstrap.toString()})(${literal(proofToken)},${literal(policy)});`:'';
  const metas=prepared.match(/<meta\b(?=[^>]*\bhttp-equiv\s*=\s*["']Content-Security-Policy["'])[^>]*>/ig)||[];
  // While a parser-inserted script runs, Chromium may ignore document.open()
  // and insert document.write() into the current document. Keep the actual
  // placeholder node and remove it explicitly only after successful delivery;
  // replacing the document alone does not prove the pending screen disappeared.
  return `<!doctype html><html><head>${metas.join('\n')}</head><body><p id="cac-region-status">正在检查时区、语言、定位和 WebRTC 保护…</p><script nonce="${nonce}">(()=>{const pending=document.getElementById('cac-region-status');try{const verified=(${bootstrap})(${literal(policy)});if(!verified.ready||!verified.webRTCDisabled)throw Error('Region check failed');${observe}document.open();document.write(${literal(prepared)});document.close();pending.remove();}catch{pending.textContent='时区、语言、定位或 WebRTC 保护未能启动。请关闭专用 VSCode，从 CC Care 重新准备并打开。';}})();</script></body></html>`;
}
function facade(real, c, id, note = () => {}, browserOpen = (profile, target) => require('./browser.cjs').open(profile, target), options = {}) {
  if (real.env.remoteName) throw Error('CAC hardened extension currently supports local VSCode only');
  const sessionId = crypto.randomUUID();
  const regionRecord=c.region?require('./region.cjs').current(c):null;
  const regionPolicy=regionRecord?JSON.parse(require('./region.cjs').environment(c,{},regionRecord).CAC_REGION_JSON):null;
  const env = overlay(real.env, {
    get machineId() { note('machineId'); return id.machineId; },
    get sessionId() { note('sessionId'); return sessionId; },
    // Always own this API in the managed Claude extension. A missing or broken
    // browser configuration must never expose the real OS/default-browser path.
    openExternal: async target => {
      if (!c.browser) throw Error('Configure the CAC dedicated browser before opening external links');
      const value = typeof target === 'string' ? target : target.toString(true);
      await browserOpen(c, value); note('dedicatedBrowserLaunch'); return true;
    },
    ...(regionRecord?{language:regionRecord.language}:{}),
    isTelemetryEnabled: false,
    onDidChangeTelemetryEnabled: () => ({ dispose() {} })
  });
  const pinned = {
    'claudeCode.claudeProcessWrapper': options.wrapper || c.wrapper,
    'claudeCode.useTerminal': false,
    'telemetry.telemetryLevel': 'off',
    'telemetry.enableTelemetry': false,
    'telemetry.enableCrashReporter': false
  };
  function configuration(section, ...args) {
    const original = real.workspace.getConfiguration(section, ...args);
    const keyOf = key => section ? `${section}.${key}` : key;
    const override = key => {
      const full = keyOf(key);
      if (full === 'claudeCode.environmentVariables') {
        const old = original.get(key, []);
        if (!Array.isArray(old)) throw Error('Claude environmentVariables must be an array');
        const authPolicy=require('./auth-policy.cjs');authPolicy.assertEnvironmentVariables(c,old);
        const vars = { ...authPolicy.environment(c,{}), CAC_ENV: c.name, DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DO_NOT_TRACK: '1', OTEL_SDK_DISABLED: 'true',...(regionRecord?require('./region.cjs').environment(c,{},regionRecord):{}) };
        require('./telemetry.cjs').applyNonessential(c, vars);
        return [...old.filter(x => x && x.name !== 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC' && !Object.hasOwn(vars, x.name) && !(regionRecord && typeof x.name === 'string' && x.name.startsWith('LC_'))), ...Object.entries(vars).map(([name, value]) => ({ name, value }))];
      }
      return pinned[full];
    };
    const get = (key, fallback) => { const value = override(key); if (value !== undefined) { note('pinnedConfiguration'); return value; } return original.get(key, fallback); };
    return overlay(original, {
      get, has: key => override(key) !== undefined || original.has(key),
      inspect: key => override(key) === undefined ? original.inspect(key) : { key: keyOf(key), defaultValue: get(key), globalValue: get(key), workspaceValue: get(key), workspaceFolderValue: get(key) },
      update: (key, ...rest) => { if (override(key) !== undefined) return Promise.reject(Error('Change CAC-owned settings through CAC and restart the dedicated window')); return original.update(key, ...rest); },
      ...Object.fromEntries(Object.entries(pinned).filter(([key]) => section && key.startsWith(section + '.')).map(([key, value]) => [key.slice(section.length + 1), value])),
      ...(section === 'claudeCode' ? { get environmentVariables() { return get('environmentVariables'); } } : {})
    });
  }
  const webviews = new WeakMap();
  function view(realView) {
    if (webviews.has(realView)) return webviews.get(realView);
    let proofToken=null;
    if(regionPolicy)realView.onDidReceiveMessage(message=>{
      const proof=panelProof(message,proofToken,regionPolicy);
      if(proof)note('webviewProtection',proof);
    });
    const wrapped = new Proxy(realView, {
      get: (target, key) => {
        if(regionPolicy&&key==='onDidReceiveMessage')return (listener,thisArg,disposables)=>target.onDidReceiveMessage(message=>{
          if(message?.kind==='cccare-private-panel-proof')return;
          return listener.call(thisArg,message);
        },undefined,disposables);
        const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
      },
      set: (target, key, value) => { if (key === 'html') { proofToken=regionPolicy?crypto.randomBytes(24).toString('hex'):null; if(regionPolicy)note('webviewProtectionPending'); value = hardenHtml(value, target.cspSource,regionPolicy,proofToken); note('webviewCsp'); } return Reflect.set(target, key, value); }
    });
    webviews.set(realView, wrapped); return wrapped;
  }
  const blockedCommands = new Set(['claude-vscode.terminal.open', 'claude-vscode.terminal.open.keyboard']);
  const refuseTerminal = () => { throw Error('CAC protected plugin uses the native chat panel. Use the CAC CLI launcher for protected terminal sessions.'); };
  const window = overlay(real.window, {
    createWebviewPanel: (...args) => { const panel = real.window.createWebviewPanel(...args); return overlay(panel, { webview: view(panel.webview) }, true); },
    registerWebviewViewProvider: (type, provider, ...args) => real.window.registerWebviewViewProvider(type, {
      resolveWebviewView: (v, ...rest) => provider.resolveWebviewView(overlay(v, { webview: view(v.webview) }, true), ...rest)
    }, ...args),
    createTerminal: () => { note('blockedCreateTerminal'); refuseTerminal(); }
  });
  // Newer plugins (2.1.340+) install a bundled companion extension (voice) into
  // the editor. The dedicated VSCode only runs the reviewed copy, so every
  // extension installation request from the plugin is refused.
  const installCommands = new Set(['workbench.extensions.installExtension', 'workbench.extensions.command.installFromVSIX', 'workbench.extensions.action.installVSIX']);
  const refuseInstall = () => Promise.reject(Error('CC Care 专用 VSCode 只运行已审核的插件，不安装其他扩展'));
  const commands = real.commands ? overlay(real.commands, {
    registerCommand: (name, callback, ...args) => real.commands.registerCommand(name, blockedCommands.has(name) ? refuseTerminal : callback, ...args),
    executeCommand: (name, ...args) => blockedCommands.has(name) ? Promise.reject(Error('Use the CAC CLI launcher for protected terminal sessions')) : installCommands.has(name) ? refuseInstall() : real.commands.executeCommand(name, ...args)
  }) : real.commands;
  const extensions = real.extensions ? overlay(real.extensions, { installExtension: refuseInstall }) : real.extensions;
  return overlay(real, { env, workspace: overlay(real.workspace, { getConfiguration: configuration }), window, ...(commands ? { commands } : {}), ...(extensions ? { extensions } : {}) });
}
module.exports = { facade, hardenHtml, overlay, panelProof };
