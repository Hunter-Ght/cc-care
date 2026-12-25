'use strict';
// Explicit offline executable test; does not read real HOME or send a prompt.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cfg = require('../runtime/config.cjs');
const privacy = require('../runtime/privacy.cjs');
const deploy = require('../runtime/deploy.cjs');
const { spawnSync } = require('node:child_process');
const binary = process.argv[2];
if (!binary || !path.isAbsolute(binary)) { process.stderr.write('Usage: node scripts/verify-native-privacy.cjs /absolute/path/to/claude\n'); process.exit(1); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-native-acceptance-'));
const previous = process.env.CAC_HOME; process.env.CAC_HOME = path.join(dir, 'private home with spaces');
try {
  const c = cfg.create('native', { mode: 'isolated', binary });
  const result = privacy.verify(c, binary);
  privacy.enable(c, binary);
  const settings = path.join(dir, 'vscode-settings.json');
  deploy.apply(deploy.plan(cfg.load(c.name), { settings }));
  const configured = deploy.json(fs.readFileSync(settings, 'utf8'));
  if (configured['claudeCode.claudeProcessWrapper'] !== path.join(cfg.envDir(c.name), 'bin', 'claude-vscode')) throw Error('VSCode wrapper setting mismatch');
  const launchPaths = {};
  for (const entry of ['run', 'vscode-run']) {
    const reportFile = path.join(cfg.envDir(c.name), 'privacy', 'last-startup.json'); fs.rmSync(reportFile, { force: true });
    // Launch the deployed shell scripts, with no inherited CAC_HOME, as GUI VSCode can.
    const env = { HOME: dir, TMPDIR: dir, PATH: process.env.PATH };
    const wrapper = path.join(cfg.envDir(c.name), 'bin', entry === 'vscode-run' ? 'claude-vscode' : 'claude');
    const args = ['-p', '(version 1) (allow default) (deny network*)', wrapper, ...(entry === 'vscode-run' ? [binary] : []), '--help'];
    const child = spawnSync('/usr/bin/sandbox-exec', args, { cwd: dir, env, encoding: 'utf8', timeout: 15000 });
    if (child.status !== 0 || !child.stdout.startsWith('Usage:') || !fs.existsSync(reportFile)) throw Error('Protected ' + entry + ' did not execute its privacy hook');
    const report = JSON.parse(fs.readFileSync(reportFile));
    if (!report.loaded || !Object.values(report.selfTests).every(Boolean)) throw Error('Protected launch self-test failed');
    launchPaths[entry] = { loaded: true, deployedWrapper: true, inheritedCacHome: false, selfTests: report.selfTests, applicationReads: report.applicationReads };
  }
  const controllerPolicy=require('../runtime/controller-sandbox.cjs').policy(c);
  // Compose the offline denial into ONE profile. macOS rejects nested sandbox_init.
  const sandboxed=spawnSync('/usr/bin/sandbox-exec',['-p',controllerPolicy+'\n(deny network*)\n',binary,'--help'],{cwd:dir,env:{HOME:dir,TMPDIR:dir,PATH:process.env.PATH},encoding:'utf8',timeout:15000});
  if(sandboxed.status!==0||!sandboxed.stdout.startsWith('Usage:'))throw Error('Native Claude did not execute under the controller sandbox: '+String(sandboxed.stderr).slice(0,300));
  process.stdout.write(JSON.stringify({ ...result, launchPaths, controllerSandboxNativeHelp:true, testedExecutable: path.basename(binary), ownConfigTouched: false, network: 'macOS-deny-network-sandbox' }, null, 2) + '\n');
} catch (e) { process.stderr.write(`Native privacy verification failed: ${e.message}\n`); process.exitCode = 1; }
finally { fs.rmSync(dir, { recursive: true, force: true }); if (previous === undefined) delete process.env.CAC_HOME; else process.env.CAC_HOME = previous; }
