'use strict';
// Stages everything the Windows App carries except node.exe and the Tauri shell.
// Runs on Windows, macOS or Linux (Go cross-compiles), so the same staging can be
// checked in CI before a Windows machine builds the installer.
//
//   node scripts/windows/stage-win-core.cjs <empty output dir>
//
// - core/: the shared runtime, staged and verified by stage-desktop-core
//   (open), with production dependencies.
// - core/runtime/native/: cccare-win-helper.exe and cccare-shim.exe.
// - core/engine/: mihomo.exe built here from the vendored, hash-checked Mihomo
//   1.19.32 source (no downloaded binary to trust), its manifest, GPL license,
//   notice and the exact source archive; cccare-convert.exe with its sources.
// - windows-build.json: the platform support report and the channel. While any
//   core Windows feature is not accepted on a real machine the channel is
//   `preview`, and build-win-app.ps1 names and labels the installer so.
//
// JSON is written as UTF-8 without a byte order mark (Node cannot parse a BOM).
// Go: CAC_GO or `go` on PATH, which must be the pinned go1.26.8.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), cp = require('node:child_process');
const ROOT = path.resolve(__dirname, '..', '..');
const GO_VERSION = 'go1.26.8';
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const writeJSON = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8' });

function go() {
  const bin = process.env.CAC_GO || 'go';
  let version;
  try { version = cp.execFileSync(bin, ['env', 'GOVERSION'], { encoding: 'utf8' }).trim(); } catch { version = ''; }
  if (version !== GO_VERSION) throw Error(`需要 ${GO_VERSION}（当前 ${version || '未找到 go'}）；请用 CAC_GO 指向固定版本`);
  return bin;
}

function goBuild(bin, cwd, out, { tags = [], gui = false } = {}) {
  const args = ['build', ...(tags.length ? ['-tags', tags.join(',')] : []), '-trimpath', '-buildvcs=false',
    '-ldflags', `-s -w -buildid=${gui ? ' -H=windowsgui' : ''}`, '-o', out, '.'];
  cp.execFileSync(bin, args, {
    cwd, stdio: 'inherit',
    env: { ...process.env, CGO_ENABLED: '0', GOOS: 'windows', GOARCH: 'amd64', GOTOOLCHAIN: 'local', GOFLAGS: '-mod=readonly' }
  });
}

async function stage(out) {
  out = path.resolve(out);
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw Error('输出目录必须为空：' + out);
  fs.mkdirSync(out, { recursive: true });
  const bin = go();
  const core = path.join(out, 'core');

  await require(path.join(ROOT, 'scripts', 'stage-desktop-core.cjs')).stage(ROOT, core, 'open');
  cp.execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
    { cwd: core, stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, NODE_OPTIONS: '', BUN_OPTIONS: '' } });

  const native = path.join(core, 'runtime', 'native');
  fs.mkdirSync(native, { recursive: true });
  // The Mac process-identity helper never ships on Windows.
  fs.rmSync(path.join(native, 'process-identity'), { force: true });
  const winNative = path.join(ROOT, 'windows-native');
  goBuild(bin, path.join(winNative, 'cmd', 'cccare-win-helper'), path.join(native, 'cccare-win-helper.exe'));
  goBuild(bin, path.join(winNative, 'cmd', 'cccare-shim'), path.join(native, 'cccare-shim.exe'), { gui: true });

  // Mihomo from the vendored source, verified against the macOS manifest's source hash.
  const mac = JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor', 'mihomo', 'manifest.json'), 'utf8'));
  const archive = path.join(ROOT, 'vendor', 'mihomo', mac.sourceArchive);
  if (sha(archive) !== mac.sourceSha256) throw Error('内置 Mihomo 源码包与清单不一致，拒绝构建');
  const work = fs.mkdtempSync(path.join(out, '.mihomo-src-'));
  cp.execFileSync('tar', ['-xzf', archive, '-C', work], { stdio: 'inherit' });
  const src = path.join(work, 'mihomo-1.19.32');
  const engine = path.join(core, 'engine');
  fs.mkdirSync(path.join(engine, 'mihomo-convert'), { recursive: true });
  goBuild(bin, src, path.join(engine, 'mihomo.exe'), { tags: ['with_gvisor'] });
  writeJSON(path.join(engine, 'manifest.json'), {
    schema: 1, version: mac.version, platform: 'win32-x64', executable: 'mihomo',
    sha256: sha(path.join(engine, 'mihomo.exe')), sourceSha256: mac.sourceSha256, sourceArchive: mac.sourceArchive,
    source: mac.source, license: 'GPL-3.0', modified: false,
    build: { goVersion: GO_VERSION, tags: ['with_gvisor'], trimpath: true, buildvcs: false, cgo: false, from: 'vendored source archive' }
  });
  writeJSON(path.join(engine, 'edition.json'), { schema: 1, edition: 'open', appMajor: 1 });
  for (const f of ['LICENSE', 'NOTICE.md', mac.sourceArchive]) fs.copyFileSync(path.join(ROOT, 'vendor', 'mihomo', f), path.join(engine, f));

  // Share-link converter (GPL-3.0), built against the same extracted source.
  const conv = path.join(ROOT, 'vendor', 'mihomo-convert');
  const convWork = path.join(work, 'convert');
  fs.mkdirSync(path.join(convWork, '.build'), { recursive: true });
  for (const f of ['main.go', 'go.mod', 'go.sum']) fs.copyFileSync(path.join(conv, f), path.join(convWork, f));
  fs.renameSync(src, path.join(convWork, '.build', 'mihomo-1.19.32'));
  const convDest = path.join(engine, 'mihomo-convert');
  goBuild(bin, convWork, path.join(convDest, 'cccare-convert.exe'));
  const convManifest = JSON.parse(fs.readFileSync(path.join(conv, 'manifest.json'), 'utf8'));
  writeJSON(path.join(convDest, 'manifest.json'), {
    ...convManifest, platform: 'win32-x64', sha256: sha(path.join(convDest, 'cccare-convert.exe')),
    build: 'CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -buildvcs=false -ldflags "-s -w -buildid="'
  });
  for (const f of ['LICENSE', 'NOTICE.md', 'main.go', 'go.mod', 'go.sum']) fs.copyFileSync(path.join(conv, f), path.join(convDest, f));
  fs.rmSync(work, { recursive: true, force: true });

  const support = require(path.join(ROOT, 'runtime', 'platform', 'support.cjs')).report('win32');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const report = { schema: 1, coreVersion: pkg.version, channel: support.releaseReady ? 'release' : 'preview', support };
  writeJSON(path.join(out, 'windows-build.json'), report);
  return report;
}

module.exports = { stage };
if (require.main === module) {
  if (!process.argv[2]) { console.error('用法：node scripts/windows/stage-win-core.cjs <空的输出目录>'); process.exit(2); }
  stage(process.argv[2]).then(r => console.log(JSON.stringify({ channel: r.channel, notReady: r.support.notReady }))).catch(e => { console.error(e.message); process.exit(1); });
}
