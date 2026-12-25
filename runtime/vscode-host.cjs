'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const cfg = require('./config.cjs');
const privacy = require('./privacy.cjs');
const managed = require('./vscode.cjs');
const { facade } = require('./vscode-facade.cjs');
function vendor(root, api) {
  const file = path.join(root, 'extension.js');
  const mod = new Module(file, module); mod.filename = file; mod.paths = Module._nodeModulePaths(root);
  const original = mod.require.bind(mod);
  // Bundle-local require facade. Other extensions do not receive a replaced vscode module.
  mod.require = name => name === 'vscode' ? api : original(name);
  mod._compile(fs.readFileSync(file, 'utf8'), file); mod.loaded = true;
  return mod.exports;
}
function entry(root, real) {
  let loaded; let injected; let report; let releaseRegion=()=>{}; let releaseEnvironment=()=>{};
  const policy = cfg.readJSON(path.join(root, 'cac-policy.json'));
  const reportFile = path.join(policy.cacHome, 'envs', policy.name, 'vscode', 'host-status.json');
  const save = () => { if (report) cfg.writeJSON(reportFile, report); };
  return {
    async activate(context) {
      if (loaded) throw Error('Restart the dedicated VSCode extension host before reactivating Claude');
      if (process.env.CAC_HOME !== policy.cacHome || process.env.CAC_VSCODE_BUILD !== policy.id || process.env.CAC_VSCODE_USER_DATA !== policy.userData) throw Error('Open the protected extension through cac vscode open, then restart its dedicated window');
      const c = cfg.load(policy.name); const checked = managed.inspect(c);
      if(c.mode==='guarded'){
        for(const folder of real.workspace.workspaceFolders||[])require('./auth-policy.cjs').assertSettings(c,folder.uri.fsPath);
        await require('./accounts.cjs').assertLaunch(c);
      }
      if (checked.state.root !== root || privacy.fileHash(path.join(root, 'extension.js')) !== policy.sourceMainHash) throw Error('Wrong protected extension instance');
      await managed.ready(c);
      const region=require('./region.cjs'),regionRecord=await region.ensure(c);
      if(regionRecord&&process.env.CAC_REGION_BINDING!==region.bindingHash(regionRecord))throw Error('Close the dedicated VSCode window and reopen it with the current exit region');
      // VSCode uses Electron's executable as process.execPath. Device helpers must
      // use the external Node selected at deployment, not launch another editor.
      fs.accessSync(policy.nodeBinary, fs.constants.X_OK);
      // Passed by cac-entry inside the extension directory, so VSCode attributes
      // the API to Claude rather than to the shared runtime outside that directory.
      if (real.env.remoteName) throw Error('Remote extension hosts are not supported');
      releaseEnvironment=require('./environment-sessions.cjs').acquire(c,{role:'vscode-window'});
      try{releaseRegion=region.acquire(c,regionRecord,{role:'vscode-host'});}catch(e){releaseEnvironment();throw e;}
      const isContainer = managed.containerBackend(c);
      const hostIdentity = isContainer ? privacy.containerHostIdentity(c) : privacy.identity(c);
      try{injected = privacy.inject(c, require('./launch.cjs').environment(c), { nodeBinary: policy.nodeBinary, directory: path.join(managed.base(c), 'privacy'), report: path.join(managed.base(c), 'host-api-selftest.json'), ...(isContainer ? { identity: hostIdentity, containerHost: true } : {}) });}catch(e){releaseEnvironment();releaseRegion();throw e;}
      for(const key of Object.keys(process.env))if(key.startsWith('LC_')&&!(key in injected))delete process.env[key];
      for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'CAC_VSCODE_CONTAINER_HOST', 'CAC_CONTAINER_CONFIG_DIR']) delete process.env[key];
      Object.assign(process.env, injected);
      let selftest;
      try { require('./privacy-hook.cjs'); selftest = cfg.readJSON(process.env.CAC_PRIVACY_REPORT); }
      catch (e) { releaseEnvironment();releaseRegion();privacy.cleanup(injected); throw e; }
      if (!selftest.loaded || !Object.values(selftest.selfTests).every(Boolean)) {releaseEnvironment();releaseRegion();privacy.cleanup(injected);throw Error('Extension host privacy self-test failed');}
      report = { schema: 1, pid: process.pid, build: policy.id, startedAt: new Date().toISOString(), loaded: false, stopped: false, containerHost: isContainer, selfTests: selftest.selfTests, observations: {}, productionTrafficAudited: false, wholeEditorIsolated: false,region:regionRecord?{timezone:regionRecord.timezone,locale:regionRecord.locale,binding:region.bindingHash(regionRecord),selfTests:selftest.region||selftest.selfTests}:null };
      try {
        const api = facade(real, c, hostIdentity, (key, detail) => { report.observations[key] = (report.observations[key] || 0) + 1; if(key==='webviewProtection')report.webviewProtection=detail; if(key==='webviewProtectionPending')report.webviewProtection={state:'pending',scope:'claude-webview-bootstrap'}; save(); }, undefined, { wrapper: policy.wrapper });
        loaded = vendor(root, api); report.loaded = true; save();
        process.once('exit', () => { report.stopped = true; save(); releaseEnvironment();releaseRegion();privacy.cleanup(injected); });
        const result = await loaded.activate(context); report.activated = true; save(); return result;
      } catch (e) { report.failed = true; save(); releaseEnvironment();releaseRegion();privacy.cleanup(injected); throw e; }
    },
    async deactivate() {
      try { return await loaded?.deactivate?.(); }
      finally { if (report) { report.stopped = true; save(); } releaseEnvironment();releaseRegion();privacy.cleanup(injected); }
    }
  };
}
module.exports = { entry, vendor };
