'use strict';
// Offline real-bundle contract test. A facade/VM harness is not a VSCode GUI test.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const cfg = require('../runtime/config.cjs');
const privacy = require('../runtime/privacy.cjs');
const vscode = require('../runtime/vscode.cjs');
const deploy = require('../runtime/deploy.cjs');
const { facade } = require('../runtime/vscode-facade.cjs');
const source = process.argv[2];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-real-extension-'));
const oldHome = process.env.CAC_HOME; process.env.CAC_HOME = path.join(dir, 'private state with spaces');
async function main() {
try {
  const audited = vscode.auditSource(source);
  let c = cfg.create('extension', { mode: 'isolated', binary: audited.binary });
  privacy.verify(c, audited.binary); privacy.enable(c, audited.binary); c = cfg.load(c.name);
  const plan = vscode.harden(c, source); assert.equal(fs.existsSync(plan.userData), false);
  const applied = vscode.harden(c, source, true); const { state } = vscode.inspect(c);
  assert.equal(vscode.harden(c, source, true).changed, false);
  assert.equal(vscode.inventory(source), audited.treeHash);
  const manifest = cfg.readJSON(path.join(state.root, 'package.json')); assert.equal(manifest.main, './cac-entry.cjs');
  const text = fs.readFileSync(path.join(state.root, 'extension.js'), 'utf8');
  const call = text.match(/function ([\w$]+)\([\w$,]+\)\{let [\w$]+=([\w$]+)\(\);if\(!([\w$]+)\([\w$]+\)\)return;([\w$]+)\([\w$]+,[\w$]+,\{appName:[\s\S]{0,900}?\},[\w$]+\.logger\)\}/);
  assert.ok(call, 'real telemetry callsite must match the studied structure');
  const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const gate = text.match(new RegExp('function ' + escape(call[3]) + '\\([\\w$]+\\)\\{[^}]+\\}'))[0];
  const alias = gate.match(/return ([\w$]+)\.env/)[1]; const truthy = gate.match(/!([\w$]+)\([\w$]+\.DO_NOT_TRACK\)/)[1];
  const real = { env: { machineId: 'UNPROTECTED-SENTINEL', sessionId: 'unprotected-session', isTelemetryEnabled: true }, workspace: { getConfiguration: () => ({ get: () => [] }) }, window: {}, version: 'test' };
  const seen = {}; const api = facade(real, { ...c, wrapper: '/private/wrapper' }, privacy.identity(c), key => { seen[key] = true; });
  assert.notEqual(api.env.machineId, real.env.machineId); assert.equal(api.env.machineId, privacy.identity(c).machineId);
  function sends(vscodeApi, env) {
    let n = 0; const context = { [alias]: vscodeApi, [truthy]: Boolean, [call[2]]: () => env, [call[4]]: () => { n++; } };
    vm.runInNewContext(`${gate}; ${call[0]}; ${call[1]}({context:{extension:{packageJSON:{version:'test'}}},authManager:{getTelemetryAuthHeaders:()=>null}},'test',{});`, context, { timeout: 1000 });
    return n;
  }
  assert.equal(sends(real, {}), 1); assert.equal(sends(api, {}), 0);
  assert.equal(sends(real, { DISABLE_TELEMETRY: '1' }), 0);
  // Exercise the unchanged vendor's actual local openURL method through our facade.
  const openMethod = text.match(/async openURL\([\w$]+\)\{[\s\S]+?(?=async openClaudeInTerminal\()/)?.[0];
  assert.ok(openMethod, 'studied vendor browser entry must exist');
  const openAlias = openMethod.match(/if\(([\w$]+)\.env\.remoteName/)[1];
  const classAlias = openMethod.match(/return [\w$]+\.env\.openExternal\(([\w$]+)\.openExternalTarget/)?.[1] || 'VendorBrowserEntry';
  const routed = []; let ordinaryBrowser = 0;
  const browserApi = facade({ ...real, env: { ...real.env, openExternal: () => { ordinaryBrowser++; } }, Uri: { parse: value => ({ toString: () => value }) } }, { ...c, browser: { engine: 'firefox', binary: '/test-only' } }, privacy.identity(c), () => {}, async (_profile, target) => routed.push(target));
  const Vendor = vm.runInNewContext(`(class ${classAlias}{${openMethod}})`, { [openAlias]: browserApi, URL }, { timeout: 1000 });
  const authURL = 'https://claude.ai/oauth/authorize?state=synthetic%2Fvalue&code_challenge=synthetic';
  await new Vendor().openURL(authURL); assert.deepEqual(routed, [authURL]); assert.equal(ordinaryBrowser, 0);

  const wrapper = path.join(cfg.envDir(c.name), 'bin', 'claude-vscode'); const originalWrapper = fs.readFileSync(wrapper);
  fs.appendFileSync(wrapper, '\n# drift'); assert.throws(() => vscode.inspect(c), /wrapper changed/); cfg.atomic(wrapper, originalWrapper, 0o700);
  const entry = path.join(state.root, 'cac-entry.cjs'); const originalEntry = fs.readFileSync(entry); fs.appendFileSync(entry, '\n// drift');
  assert.throws(() => vscode.inspect(c), /integrity/);
  cfg.atomic(entry, originalEntry);
  const changedSettings = path.join(state.userData, 'User', 'settings.json');
  const settings = deploy.json(fs.readFileSync(changedSettings, 'utf8')); settings['editor.fontSize'] = 17; cfg.writeJSON(changedSettings, settings);
  deploy.rollback(applied.deployment);
  assert.equal(deploy.json(fs.readFileSync(changedSettings, 'utf8'))['editor.fontSize'], 17);
  assert.equal(fs.existsSync(vscode.stateFile(c)), false);
  vscode.harden(c, source, true); vscode.inspect(c);
  process.stdout.write(JSON.stringify({ version: audited.version, testedAt: new Date().toISOString(), sourceHash: audited.treeHash, mainHash: audited.mainHash, implementationHash: vscode.implementationHash(), privateCopy: true, originalUnchanged: true, perEnvironmentVSCodeIdentity: true, actualVendorBrowserEntryRouted: true, actualVendorTelemetryGate: { unprotectedControl: 1, facadeProtected: 0, environmentDisabled: 0 }, modifiedCopyRefused: true, modifiedWrapperRefused: true, rollbackPreservedUnrelatedSettings: true, reapplyAfterRollback: true, offlineNativeBackendProbe: true, wholeExtensionActivated: false, realVSCodePanelTested: false, authenticatedRequestsTested: false }, null, 2) + '\n');
} catch (e) { process.stderr.write(e.stack + '\n'); process.exitCode = 1; }
finally { fs.rmSync(dir, { recursive: true, force: true }); if (oldHome === undefined) delete process.env.CAC_HOME; else process.env.CAC_HOME = oldHome; }

}
main().catch(e => { process.stderr.write(String(e) + '\n'); process.exitCode = 1; });
