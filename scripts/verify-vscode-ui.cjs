'use strict';
// Default: IP-denial sandbox trial. --local-gui: real GUI with a rejecting HTTP
// proxy, separate HOME/config and Electron sandbox intact; NOT OS network isolation.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync, spawn } = require('node:child_process');
const cfg = require('../runtime/config.cjs');
const privacy = require('../runtime/privacy.cjs');
const vscode = require('../runtime/vscode.cjs');
const source = process.argv[2], editor = process.argv[3];
const localGui = process.argv[4] === '--local-gui';
if (process.argv[4] && !localGui) throw Error('Unknown GUI test option');
if (!source || !editor || !path.isAbsolute(editor)) throw Error('Usage: node scripts/verify-vscode-ui.cjs /extension/directory /VSCode.app/Contents/MacOS/Code');
const dir = fs.mkdtempSync('/private/tmp/cac-gui-');
const previous = process.env.CAC_HOME; process.env.CAC_HOME = path.join(dir, 'state with spaces');
let result, rejectProxy, rejectedRequests = 0;
async function main() {
try {
  const binary = vscode.auditSource(source).binary;
  if (localGui) {
    rejectProxy = require('node:http').createServer((_req, res) => { rejectedRequests++; res.writeHead(503); res.end(); });
    rejectProxy.on('connect', (_req, socket) => { rejectedRequests++; socket.end('HTTP/1.1 503 Test proxy denies all upstream traffic\r\nConnection: close\r\n\r\n'); });
    await new Promise((resolve, reject) => { rejectProxy.once('error', reject); rejectProxy.listen(0, '127.0.0.1', resolve); });
  }
  let c = cfg.create('gui', { mode: localGui ? 'proxy' : 'isolated', ...(localGui ? { upstream: 'http://127.0.0.1:' + rejectProxy.address().port } : {}), binary });
  privacy.verify(c, binary); privacy.enable(c, binary); c = cfg.load(c.name);
  vscode.harden(c, source, true); const { state } = vscode.inspect(c);
  const proof = path.join(dir, 'gui-proof.json'); const runner = path.join(dir, 'runner.cjs');
  const statusFile = path.join(vscode.base(c), 'host-status.json');
  fs.writeFileSync(runner, `'use strict';
const fs=require('node:fs'),vscode=require('vscode');
exports.run=async()=>{
  try {
    const ext=vscode.extensions.all.find(e=>e.id.toLowerCase()==='anthropic.claude-code');
    if(!ext)throw Error('Protected Claude extension was not discovered');
    await ext.activate();
    await vscode.commands.executeCommand('claude-vscode.editor.open');
    const deadline=Date.now()+20000; let status;
    while(Date.now()<deadline){
      if(fs.existsSync(${JSON.stringify(statusFile)}))status=JSON.parse(fs.readFileSync(${JSON.stringify(statusFile)},'utf8'));
      if(status?.activated&&status?.observations.webviewCsp)break;
      await new Promise(r=>setTimeout(r,100));
    }
    if(!status?.activated||!status.observations.webviewCsp)throw Error('Real host activation or webview CSP was not observed');
    fs.writeFileSync(${JSON.stringify(proof)},JSON.stringify({passed:true,editorVersion:vscode.version,extensionActive:ext.isActive,hostActivated:status.activated,hostSelfTests:status.selfTests,observations:status.observations,realPanelCreated:true,authenticatedRequestsTested:false}));
  }catch(e){fs.writeFileSync(${JSON.stringify(proof)},JSON.stringify({passed:false,error:String(e?.stack||e)}));throw e;}
};\n`, { mode: 0o600 });
  const policy = '(version 1) (allow default) (deny network*) (allow network* (local unix-socket) (remote unix-socket)) (deny process-exec (literal "/usr/bin/security") (literal "/usr/bin/open"))';
  const env = { HOME: dir, TMPDIR: dir, PATH: process.env.PATH, CAC_HOME: cfg.home(), CAC_VSCODE_BUILD: state.id, CAC_VSCODE_USER_DATA: state.userData, DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DO_NOT_TRACK: '1' };
  if (!localGui) {
  const denyTest = spawnSync('/usr/bin/sandbox-exec', ['-p', policy, process.execPath, '-e', `const net=require('net'),cp=require('child_process');let checks=0;for(const host of ['127.0.0.1','::1']){const s=net.connect(65534,host);s.on('connect',()=>process.exit(10));s.on('error',e=>{if(e.code!=='EPERM')process.exit(11);if(++checks===2){const r=cp.spawnSync('/usr/bin/security',['-h']);process.exit(r.error?.code==='EPERM'?0:12)}})}setTimeout(()=>process.exit(13),2000);`], { env, encoding: 'utf8', timeout: 4000 });
  if (denyTest.status !== 0) throw Error('GUI test IP/keychain sandbox preflight failed');
  }
  if (localGui) {
    const args = [...vscode.openArguments(state, []), '--extensionDevelopmentPath=' + state.root, '--extensionTestsPath=' + runner, '--skip-welcome', '--skip-release-notes', '--disable-updates', ...require('./vscode-ui-policy.cjs').credentialFlags(), '--proxy-server=' + c.upstream, '--disable-quic', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'];
    Object.assign(env, require('../runtime/launch.cjs').environment(c, env));
    result = spawn(editor, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    result.stderrText = '';
    result.stderr.on('data', chunk => { result.stderrText = (result.stderrText + chunk).slice(-8000); });
    result.stdout.resume();
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { try { process.kill(-result.pid, 'SIGTERM'); } catch {} resolve(); }, 50000);
      result.once('error', e => { clearTimeout(timeout); reject(e); });
      result.once('exit', () => { clearTimeout(timeout); resolve(); });
    });
    result.stderr = result.stderrText;
  } else result = spawnSync('/usr/bin/sandbox-exec', ['-p', policy, editor, ...vscode.openArguments(state, []), '--extensionDevelopmentPath=' + state.root, '--extensionTestsPath=' + runner, '--skip-welcome', '--skip-release-notes', ...require('./vscode-ui-policy.cjs').credentialFlags()], { cwd: dir, env, encoding: 'utf8', timeout: 55000, maxBuffer: 2 * 1024 * 1024, detached: true });
  if (!fs.existsSync(proof)) throw Error('No GUI proof; ' + String(result.stderr).slice(-1600));
  const output = cfg.readJSON(proof);
  if (!output.passed) throw Error(output.error);
  process.stdout.write(JSON.stringify({ ...output, testedAt: new Date().toISOString(), extensionVersion: state.version, implementationHash: vscode.implementationHash(), network: localGui ? 'rejecting-HTTP-proxy-not-OS-isolation' : 'IP-denied-unix-IPC-only-sandbox', rejectedProxyRequests: rejectedRequests, keychainCommandDenied: !localGui, mockKeychainForDisposableFixture:process.platform==='darwin', credentialStoreUnderTest:false, loginAttempted: false, credentialsImported: false, wholeEditorIsolated: false }, null, 2) + '\n');
} catch (e) {
  process.stdout.write(JSON.stringify({ passed: false, testedAt: new Date().toISOString(), realVSCodePanelTested: false, authenticatedRequestsTested: false, network: localGui ? 'rejecting-HTTP-proxy-not-OS-isolation' : 'IP-denied-unix-IPC-only-sandbox', reason: String(e.message).replaceAll(dir, '<temporary-directory>') }, null, 2) + '\n');
  process.stderr.write(String(e.stack || e) + '\n'); process.exitCode = 1;
}
finally {
  // Only the newly created test process group. Never quit the user's existing editor.
  if (result?.pid) { try { process.kill(-result.pid, 'SIGTERM'); } catch {} }
  if (rejectProxy) { rejectProxy.closeAllConnections(); await new Promise(resolve => rejectProxy.close(resolve)); }
  fs.rmSync(dir, { recursive: true, force: true }); if (previous === undefined) delete process.env.CAC_HOME; else process.env.CAC_HOME = previous;
}

}
main().catch(e => { process.stderr.write(String(e) + '\n'); process.exitCode = 1; });
