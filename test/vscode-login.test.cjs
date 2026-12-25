'use strict';
// Optional offline contract checks against the exact locally installed vendor
// bundles. No bundle activation, subprocess, network, or real OAuth is performed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const vscode = require('../runtime/vscode.cjs');
const { facade, hardenHtml } = require('../runtime/vscode-facade.cjs');

for (const version of ['2.1.296', '2.1.304']) {
  const source = path.join(os.homedir(), '.vscode', 'extensions', `anthropic.claude-code-${version}-darwin-arm64`);
  test(`exact vendor ${version} local OAuth entry routes or refuses without a default-browser fallback`, { skip: !fs.existsSync(path.join(source, 'extension.js')) }, async () => {
    const audit = vscode.auditSource(source); assert.equal(audit.version, version);
    const text = fs.readFileSync(path.join(source, 'extension.js'), 'utf8');
    const method = text.match(/async openURL\(\$\)\{[\s\S]+?(?=async openClaudeInTerminal\()/)?.[0];
    assert.ok(method, 'studied vendor openURL method must exist');
    const apiAlias = method.match(/if\(([\w$]+)\.env\.remoteName/)[1];
    const classAlias = method.match(/return [\w$]+\.env\.openExternal\(([\w$]+)\.openExternalTarget/)?.[1] || 'VendorBrowserEntry';
    let ordinary = 0; let unexpectedShell = 0; const launches = [];
    const real = { env: { openExternal: async () => { ordinary++; return true; } }, workspace: {}, window: {}, Uri: { parse: value => ({ toString: () => value }) } };
    function entry(browser, launch) {
      const api = facade(real, { name: 'fixture', browser }, {}, () => {}, launch);
      // No process or shell variables are supplied. The real local branch must
      // reach the API facade; attempting remote BROWSER resolution fails here.
      const Vendor = vm.runInNewContext(`(class ${classAlias}{${method}})`, { [apiAlias]: api, URL, process: { env: { get BROWSER() { unexpectedShell++; throw Error('Unexpected BROWSER path'); } } } }, { timeout: 1000 });
      return new Vendor();
    }
    const target = 'https://example.invalid/oauth/authorize?state=synthetic%2Fvalue&code_challenge=synthetic';
    const configured = { engine: 'firefox', binary: '/fixture-only' };
    assert.equal(await entry(configured, async (_c, value) => launches.push(value)).openURL(target), true);
    assert.deepEqual(launches, [target]);
    await assert.rejects(entry(undefined, async () => { throw Error('Must not launch'); }).openURL(target), /Configure the CAC dedicated browser/);
    await assert.rejects(entry(configured, async () => { throw Error('Browser unavailable'); }).openURL(target), /Browser unavailable/);
    assert.equal(ordinary, 0); assert.equal(unexpectedShell, 0);
  });
}

const hostPrelude = '/Applications/Visual Studio Code.app/Contents/Resources/app/out/vs/workbench/contrib/webview/browser/pre/index.html';
test('installed VSCode host link handler cannot bypass the guarded document event path', { skip: !fs.existsSync(hostPrelude) }, () => {
  const text = fs.readFileSync(hostPrelude, 'utf8');
  const body = text.match(/const handleInnerClick = \(event\) => \{([\s\S]*?)\n\t\t\};/)?.[0];
  assert.ok(body, 'installed host click handler must match the inspected structure');
  assert.ok(text.includes("contentWindow.addEventListener('click', handleInnerClick)"));
  let hostOpens = 0;
  const handle = vm.runInNewContext(`${body}; handleInnerClick;`, { hostMessaging: { postMessage: kind => { if (kind === 'did-click-link') hostOpens++; } } }, { timeout: 1000 });
  let stopped = false; const element = { tagName: 'A', href: 'https://example.invalid/', getAttribute: () => 'https://example.invalid/' };
  element.closest = () => element;
  const event = { isTrusted: true, defaultPrevented: true, view: { document: { querySelector: () => null } }, composedPath: () => [element], target: { closest: () => element }, preventDefault() { this.defaultPrevented = true; }, stopPropagation: () => { stopped = true; } };
  handle(event); assert.equal(hostOpens, 1, 'preventDefault alone does not block VSCode host opening');
  const html = hardenHtml(`<head><meta http-equiv="Content-Security-Policy" content="script-src 'nonce-test';"></head>`, 'vscode-webview://test');
  const guards = {};
  vm.runInNewContext(html.match(/<script nonce="test">([\s\S]*?)<\/script>/)[1], { document: { addEventListener: (kind, fn, capture) => { (guards[kind] ||= {})[capture ? 'capture' : 'bubble'] = fn; } } }, { timeout: 1000 });
  guards.click.capture(event);
  let vendorMessage = 0; vendorMessage++; // React #root bubble handler.
  guards.click.bubble(event);
  if (!stopped) handle(event); // VSCode host contentWindow bubble listener.
  assert.equal(vendorMessage, 1); assert.equal(hostOpens, 1); assert.equal(stopped, true);
});

test('disposable GUI keychain policy is platform-specific and absent from production arguments',()=>{
 const {credentialFlags}=require('../scripts/vscode-ui-policy.cjs');
 assert.deepEqual(credentialFlags('darwin'),['--use-mock-keychain']);assert.deepEqual(credentialFlags('linux'),['--password-store=basic']);assert.deepEqual(credentialFlags('win32'),[]);
 const args=vscode.openArguments({userData:'/private/tmp/cac-test-user',extensions:'/private/tmp/cac-test-extensions'},[]);
 assert(!args.some(a=>/mock-keychain|password-store/.test(a)));
});
