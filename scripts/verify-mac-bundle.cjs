'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto'), assert = require('node:assert/strict'), { execFileSync, spawnSync } = require('node:child_process');
const app = path.resolve(process.argv[2] || 'dist/CC Care.app'), resources = path.join(app, 'Contents/Resources');
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }));
assert.equal(info.CFBundleIdentifier, 'local.cac.desktop', 'Existing preferences identity must remain stable');
assert.equal(info.CFBundleName, 'CC Care'); assert.equal(info.CFBundleDisplayName, 'CC Care'); assert.equal(info.CFBundleExecutable, 'CCCare'); assert.equal(info.CFBundleShortVersionString, '0.37.24');
const edition = info.CCCareEdition; assert.equal(edition, 'open', 'CCCareEdition must be open');
const engineManifest = JSON.parse(fs.readFileSync(path.join(resources, 'core/engine/manifest.json'))), engineName = require('../runtime/engine-artifact.cjs').executableName(engineManifest);
const editionMarker = JSON.parse(fs.readFileSync(path.join(resources, 'core/engine/edition.json'))); assert.equal(editionMarker.schema, 1); assert.equal(editionMarker.edition, edition); assert.equal(editionMarker.appMajor, 1);
assert.equal(engineName, 'mihomo');
assert.ok(fs.statSync(path.join(app, 'Contents/MacOS', info.CFBundleExecutable)).isFile());
const data = fs.readFileSync(path.join(resources, 'runtime-manifest.json')), manifest = JSON.parse(data);
assert.equal(hash(data), fs.readFileSync(path.join(resources, 'runtime-id'), 'utf8'));
const cindyPlugin = 'Integrations/CC-Care-Claude.cindy';
assert.ok(manifest[cindyPlugin], 'Cindy plugin must be covered by the runtime manifest');
execFileSync('python3', [path.join(__dirname, 'package-cindy-plugin.py'), '--verify', path.join(resources, cindyPlugin)]);
for (const [relative, expected] of Object.entries(manifest)) {
  assert.ok(!path.isAbsolute(relative) && !relative.split('/').includes('..'));
  assert.ok(!/\.vsix$/i.test(relative) && !relative.split('/').includes('native-binary') && path.basename(relative) !== 'extension.vsixmanifest', 'Vendor plugin payload must be acquired separately: ' + relative);
  const file = path.join(resources, relative); assert.equal(fs.lstatSync(file).isSymbolicLink(), false, relative);
  assert.equal(hash(fs.readFileSync(file)), expected, relative);
}
// Windows-only programs and packaging never enter the Mac App. The shared
// runtime/platform/*.cjs adapters do: the macOS code paths run through them.
for (const relative of Object.keys(manifest)) {
  const parts = relative.split('/');
  assert.ok(!/\.(exe|dll|ps1|msi|cmd|bat)$/i.test(relative), 'Windows artifact in the Mac App: ' + relative);
  assert.ok(!parts.some(p => ['windows-app', 'windows-native', 'windows'].includes(p)), 'Windows directory in the Mac App: ' + relative);
  assert.ok(!/cccare-(win-helper|wfp-service|shim)/.test(relative), 'Windows helper in the Mac App: ' + relative);
}
(function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name), st = fs.lstatSync(file);
    if (st.isDirectory() && !st.isSymbolicLink()) walk(file);
    else assert.ok(!/\.(exe|dll|ps1|msi)$/i.test(name), 'Windows artifact in the Mac App: ' + path.relative(app, file));
  }
})(app);
for (const script of ['verify-native-privacy.cjs', 'verify-offline-files.cjs', 'verify-vscode-extension.cjs', 'verify-account-namespace.cjs', 'verify-browser-handoff-region.cjs', 'verify-native-region.cjs', 'verify-program-version-roundtrip.cjs', 'verify-vscode-region.cjs']) {
  assert.ok(manifest['core/scripts/' + script], 'In-app review verifier must be bundled: ' + script);
}
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'pipe' });
function localSignature(file) {
  const result = spawnSync('/usr/bin/codesign', ['-d', '--verbose=2', file], { encoding: 'utf8' });
  assert.equal(result.status, 0, 'Cannot inspect signature');
  assert.match(result.stderr, /^Signature=adhoc$/m, 'This local build must use ad-hoc signing');
  assert.doesNotMatch(result.stderr, /^Authority=/m, 'Local build must not depend on a certificate');
}
localSignature(app);
for (const file of ['node', 'NetworkHelper', 'core/engine/' + engineName, 'core/engine/mihomo-convert/cccare-convert', 'core/runtime/native/process-identity', ...fs.readdirSync(path.join(resources, 'lib')).map(x => 'lib/' + x)]) {
  const stat = fs.lstatSync(path.join(resources, file)); assert.ok(stat.isFile() && !stat.isSymbolicLink()); assert.equal(stat.mode & 0o6000, 0, 'Bundled helpers must not be setuid/setgid');
  localSignature(path.join(resources, file));
  const deps = execFileSync('/usr/bin/otool', ['-L', path.join(resources, file)], { encoding: 'utf8' }).split('\n').slice(1).map(x => x.trim().split(' (')[0]).filter(Boolean);
  assert.ok(deps.every(d => d.startsWith('@loader_path/') || d.startsWith('/usr/lib/') || d.startsWith('/System/Library/')), file + ': non-portable dependency');
}
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-bundle-verify-'));
try {
  const env = { ...process.env, CAC_HOME: home, NODE_OPTIONS: '', BUN_OPTIONS: '' };
  const node = path.join(resources, 'node'); assert.ok(execFileSync(node, ['--version'], { encoding: 'utf8', env }).startsWith('v22.'));
  const version = execFileSync(node, [path.join(resources, 'core/bin/cac.cjs'), '--version'], { encoding: 'utf8', env }).trim();
  assert.ok(version.includes(require('../package.json').version), 'App must contain the current core version');
  const distribution = require('./verify-desktop-distribution.cjs').verify(app); assert.equal(distribution.edition, edition);
  const storage = JSON.parse(execFileSync(node, [path.join(resources, 'core/bin/desktop.cjs'), 'storage-scan'], { encoding: 'utf8', env }));
  assert.equal(storage.schema, 1); assert.deepEqual(storage.items, []);
  const overview = JSON.parse(execFileSync(node, [path.join(resources, 'core/bin/desktop.cjs'), 'storage-scan', 'overview'], { encoding: 'utf8', env }));
  assert.equal(overview.mode, 'overview'); assert.deepEqual(overview.items, []);
  assert.deepEqual(fs.readdirSync(home), [], 'Storage discovery must not create a profile or bookkeeping on a clean home');
  assert.ok(fs.readFileSync(path.join(resources, 'Help/程序与存储-0.36.md'), 'utf8').includes('不需要迁移'));
  const installerStatus = JSON.parse(execFileSync(node, [path.join(resources, 'core/bin/desktop.cjs'), 'extension-status'], { encoding: 'utf8', env }));
  assert.equal(installerStatus.version, '2.1.321'); assert.equal(installerStatus.ready, false); assert.equal(installerStatus.cached, false);
  assert.ok(installerStatus.extension.startsWith(home + path.sep)); assert.ok(installerStatus.binary.startsWith(home + path.sep));
  assert.equal(new URL(installerStatus.source).hostname, 'marketplace.visualstudio.com');
  assert.deepEqual(fs.readdirSync(home), [], 'Reading download status must not create accounts, profiles or cache directories');
  const engineInfo = JSON.parse(execFileSync(node, [path.join(resources, 'core/bin/desktop.cjs'), 'private-engine-info'], { encoding: 'utf8', env }));
  assert.equal(engineInfo.bundled, true); assert.equal(engineInfo.version, 'v1.19.32');
  const em = engineManifest;
  assert.equal(hash(fs.readFileSync(path.join(resources, 'core/engine', engineName))), em.sha256);
  assert.equal(hash(fs.readFileSync(path.join(resources, 'core/engine', em.sourceArchive))), em.sourceSha256);
  assert.ok(fs.readFileSync(path.join(resources, 'core/engine/LICENSE'), 'utf8').includes('GNU GENERAL PUBLIC LICENSE'));
  const sourcePlan = JSON.parse(execFileSync(node, [path.join(resources, 'core/bin/desktop.cjs'), 'isp-source-plan', '{}'], { encoding: 'utf8', env }));
  assert.equal(sourcePlan.provider, 'isp_2'); assert.equal(sourcePlan.mlkem, true); assert.equal(sourcePlan.appliesNetworkChanges, false);
  assert.equal(sourcePlan.script, fs.readFileSync(path.join(resources, 'Help/clash-party-isp_2.js'), 'utf8'));
  assert.ok(fs.readFileSync(path.join(resources, 'Help/isp_2覆写脚本与迁移说明.md'), 'utf8').includes('support-x25519mlkem768'));
  assert.ok(fs.readFileSync(path.join(resources, 'Help/普通订阅接入-ClashParty与Verge.md'), 'utf8').includes('扩展脚本'));
  for (const file of ['Help/许可协议.md', 'Help/THIRD_PARTY_NOTICES.md', 'core/LICENSE', 'core/THIRD_PARTY_NOTICES.md', 'core/engine/LICENSE', 'core/engine/mihomo-convert/LICENSE', 'ThirdPartyNotices/manifest.json', 'ThirdPartyNotices/node-LICENSE', 'core/engine/mihomo-v1.19.32-source.tar.gz', 'core/engine/mihomo-convert/main.go', 'core/engine/mihomo-convert/go.mod', 'core/engine/mihomo-convert/go.sum']) {
    assert.ok(fs.statSync(path.join(resources, file)).size > 0, file);
  }
  assert.ok(fs.readFileSync(path.join(resources, 'core/THIRD_PARTY_NOTICES.md'), 'utf8').includes('Copyright (c) 2025 nmhjklnm'), 'upstream MIT notice retained');
  assert.ok(fs.readFileSync(path.join(resources, 'ThirdPartyNotices/node-LICENSE'), 'utf8').includes('Node.js is licensed for use as follows'), 'Node.js license');
  assert.deepEqual(fs.readdirSync(path.join(resources, 'lib')), [], 'Bundled Node must be the official self-contained build (no Homebrew dylibs)');
  {
    const minos = /minos (\d+)\.(\d+)/.exec(execFileSync('/usr/bin/vtool', ['-show-build', path.join(resources, 'node')], { encoding: 'utf8' })), need = String(info.LSMinimumSystemVersion || '').split('.').map(Number);
    assert.ok(minos && (Number(minos[1]) < need[0] || Number(minos[1]) === need[0] && Number(minos[2]) <= (need[1] || 0)), 'node targets a newer macOS than LSMinimumSystemVersion');
  }
  assert.ok(fs.existsSync(path.join(resources, 'core/runtime/clash-setup.cjs')));
  assert.deepEqual(fs.readdirSync(home), [], 'Generating a source script must not create or deploy profiles');
  assert.deepEqual(JSON.parse(execFileSync(node, [path.join(resources, 'core/bin/desktop.cjs'), 'workflow-list', 'fixture'], { encoding: 'utf8', env })), []);
  const generated = JSON.parse(execFileSync(node, ['-e', `const cfg=require(${JSON.stringify(path.join(resources, 'core/runtime/config.cjs'))});const deploy=require(${JSON.stringify(path.join(resources, 'core/runtime/deploy.cjs'))});const c=cfg.create('bundle-startup-fixture',{expectedNode:'fixture-only',expectedCountry:'US'});process.stdout.write(JSON.stringify(deploy.plan(c,{service:true}).operations.find(o=>o.kind==='service').after));`], { encoding: 'utf8', env }));
  const service = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: generated, encoding: 'utf8' }));
  assert.equal(service.ProcessType, 'Interactive'); assert.equal(service.Program, fs.realpathSync(node)); assert.equal(service.ProgramArguments[0], service.Program); assert.equal(service.EnvironmentVariables.CAC_HOME, home);
  const plan = { service: 'Wi-Fi', before: { ipv6: 'automatic', dns: [] }, after: { ipv6: 'off', dns: ['1.1.1.1'] } };
  assert.deepEqual(JSON.parse(execFileSync(path.join(resources, 'NetworkHelper'), ['validate', Buffer.from(JSON.stringify(plan)).toString('base64')], { encoding: 'utf8' })), plan);
  const vzCheck = JSON.parse(execFileSync(path.join(resources, 'VZHelper'), ['check'], { encoding: 'utf8', timeout: 5000 }));
  assert.equal(vzCheck.available, true, 'Bundled VZHelper must report Virtualization available');
  console.log(JSON.stringify({ passed: true, appName: info.CFBundleName, desktopVersion: info.CFBundleShortVersionString, edition, bundleIdentifier: info.CFBundleIdentifier, executable: info.CFBundleExecutable, resourcesVerified: Object.keys(manifest).length, coreVersion: version, signing: 'ad-hoc', certificateRequired: false, appleNotarized: false, gatekeeperAssessment: 'not-asserted', nodeRelocatable: true, privateEngine: { version: engineInfo.version, bundled: engineInfo.bundled, sourceArchiveVerified: true, component: engineName, licenseIncluded: true, sourceAndBinarySeparateFromVendorPlugin: true }, ispSourceTools: { bundledScriptMatchesGenerator: true, mlkemFixIncluded: true, offlineGenerationCreatesProfiles: false }, pluginAcquisition: { supportedVersion: installerStatus.version, cleanHomeReady: installerStatus.ready, statusCreatesProfiles: false, vendorPayloadRedistributed: false, actualDownloadTested: false }, startupDefinition: { interactive: true, realBundledNode: true, homePinned: true, serviceLoaded: false }, systemNetworkModified: false }, null, 2));
} finally { fs.rmSync(home, { recursive: true, force: true }); }
