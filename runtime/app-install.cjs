'use strict';
// In-place install of an already verified commercial update.
//
// app-update.cjs proves that a DMG is the one the signed manifest names. This
// module turns that DMG into a staged copy of the App next to the installed one
// (same volume, so the later swap is a rename) and re-checks the copy itself:
// bundle id, version, edition, minimum macOS and the code signature. The swap
// needs the running App to quit first, so it is done by app-swap.sh after exit.
// Nothing here stops Guard, touches environments, licenses or user data.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const update = require('./app-update.cjs');

const BUNDLE_ID = 'local.cac.desktop';
const STAGE_PREFIX = '.CC Care.update-';
const BACKUP_PREFIX = '.CC Care.previous-';
// <prefix><epoch ms>-<8 hex>.app
const STAGED_RE = /^\.CC Care\.(update|previous)-(\d{13})-[a-f0-9]{8}\.app$/;
const SWEEP_AFTER_MS = 10 * 60 * 1000;
const ENV = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' };

const fail = (code, message) => Object.assign(Error(message), { code });

function plistValue(file, key, deps = {}) {
  if (deps.readPlist) return deps.readPlist(file, key);
  try {
    return cp.execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', file], { encoding: 'utf8', env: ENV, timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return ''; }
}

function macVersion(deps = {}) {
  if (deps.macVersion) return deps.macVersion();
  try { return cp.execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', env: ENV, timeout: 5000 }).trim(); } catch { return ''; }
}

function majorAtLeast(have, need) {
  const h = Number(String(have).split('.')[0]), n = Number(String(need).split('.')[0]);
  if (!Number.isFinite(h) || !Number.isFinite(n)) return false;
  return h >= n;
}

// The installed App must be a real, replaceable commercial CC Care bundle.
function assertInstallable(appPath, deps = {}) {
  if (typeof appPath !== 'string' || !path.isAbsolute(appPath) || /[\0\r\n]/.test(appPath) || !appPath.endsWith('.app')) {
    throw fail('CC_UPDATE_APP_PATH', '无法确定当前 App 的位置');
  }
  const resolved = path.resolve(appPath);
  if (resolved.startsWith('/Volumes/') || resolved.includes('/AppTranslocation/')) {
    throw fail('CC_UPDATE_APP_LOCATION', '请先把 CC Care 拖到“应用程序”文件夹再更新；磁盘映像或隔离位置里的 App 不能原地替换。');
  }
  let st;
  try { st = fs.lstatSync(resolved); } catch { throw fail('CC_UPDATE_APP_PATH', '找不到当前 App'); }
  if (!st.isDirectory() || st.isSymbolicLink()) throw fail('CC_UPDATE_APP_PATH', '当前 App 的位置不是普通的 App 包');
  const parent = path.dirname(resolved);
  try { fs.accessSync(parent, fs.constants.W_OK); } catch {
    throw fail('CC_UPDATE_NOT_WRITABLE', '没有权限替换 “' + path.basename(parent) + '” 里的 CC Care。请改用“打开安装包”手动拖入，或用管理员账号更新。');
  }
  const plist = path.join(resolved, 'Contents', 'Info.plist');
  if (plistValue(plist, 'CFBundleIdentifier', deps) !== BUNDLE_ID || plistValue(plist, 'CCCareEdition', deps) !== 'open') {
    throw fail('CC_UPDATE_EDITION', '只有公开发行版 App 可以用这个更新');
  }
  return { appPath: resolved, parent };
}

// Remove leftovers of an earlier, abandoned update (never anything else).
function sweep(appPath, deps = {}) {
  const now = (deps.now || Date.now)();
  const parent = path.dirname(path.resolve(appPath));
  const removed = [];
  let names;
  try { names = fs.readdirSync(parent); } catch { return { removed }; }
  for (const name of names) {
    const m = name.match(STAGED_RE);
    if (!m || now - Number(m[2]) < SWEEP_AFTER_MS) continue;
    const full = path.join(parent, name);
    try {
      const st = fs.lstatSync(full);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      if (m[1] === 'previous' && now - st.mtimeMs < SWEEP_AFTER_MS) continue;
      fs.rmSync(full, { recursive: true, force: true });
      removed.push(name);
    } catch {}
  }
  return { removed };
}

function detachPath(mountPoint) {
  // Spotlight or diskarbitration may hold a fresh mount for a moment.
  for (const args of [['detach', mountPoint], ['detach', mountPoint], ['detach', '-force', mountPoint]]) {
    try { cp.execFileSync('/usr/bin/hdiutil', args, { env: ENV, timeout: 60000, stdio: 'ignore' }); return true; } catch {}
    cp.spawnSync('/bin/sleep', ['1'], { env: ENV });
  }
  return false;
}

function attach(dmg, deps = {}) {
  if (deps.attach) return deps.attach(dmg);
  // hdiutil reports real paths (/private/var/...), so compare against the real temp folder.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-care-update-mnt-')));
  let xml;
  try {
    xml = cp.execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-noverify', '-noautoopen', '-plist', '-mountrandom', root, dmg], { encoding: 'utf8', env: ENV, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    fs.rmSync(root, { recursive: true, force: true });
    throw fail('CC_UPDATE_MOUNT', '无法打开已校验的安装包，请稍后重试');
  }
  const all = [...xml.matchAll(/<key>mount-point<\/key>\s*<string>([^<]*)<\/string>/g)].map(m => m[1]);
  const mounts = all.filter(p => p.startsWith(root + '/'));
  if (!mounts.length) {
    for (const p of all) detachPath(p);
    try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
    throw fail('CC_UPDATE_MOUNT', '安装包没有挂载出内容');
  }
  return { mountPoint: mounts[0], root };
}

function detach(mount, deps = {}) {
  if (deps.detach) return deps.detach(mount);
  detachPath(mount.mountPoint);
  try { fs.rmSync(mount.root, { recursive: true, force: true }); } catch {}
}

function copyApp(source, destination, deps = {}) {
  if (deps.copyApp) return deps.copyApp(source, destination);
  // ditto keeps symlinks, modes and resource forks; the DMG is another volume, so no clone.
  cp.execFileSync('/usr/bin/ditto', ['--noqtn', source, destination], { env: ENV, timeout: 600000, stdio: 'ignore' });
}

function verifySignature(app, deps = {}) {
  if (deps.verifySignature) return deps.verifySignature(app);
  cp.execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { env: ENV, timeout: 300000, stdio: 'ignore' });
}

// The staged copy must be exactly the release the manifest named.
function assertStaged(staged, v, deps = {}) {
  const plist = path.join(staged, 'Contents', 'Info.plist');
  if (plistValue(plist, 'CFBundleIdentifier', deps) !== BUNDLE_ID) throw fail('CC_UPDATE_CONTENT', '安装包里的 App 标识不符，已放弃');
  if (plistValue(plist, 'CFBundleShortVersionString', deps) !== v.version) throw fail('CC_UPDATE_CONTENT', '安装包里的版本与签名清单不一致，已放弃');
  if (plistValue(plist, 'CCCareEdition', deps) !== 'open') throw fail('CC_UPDATE_CONTENT', '安装包不是公开发行版，已放弃');
  const need = plistValue(plist, 'LSMinimumSystemVersion', deps);
  const have = macVersion(deps);
  if (need && have && !majorAtLeast(have, need)) throw fail('CC_UPDATE_OS', '新版需要 macOS ' + need + ' 或更新，这台 Mac 是 ' + have + '，不会替换当前版本。');
  const exec = plistValue(plist, 'CFBundleExecutable', deps);
  if (!exec || exec.includes('/')) throw fail('CC_UPDATE_CONTENT', '安装包里的 App 缺少可执行文件');
  const fm = deps.exists || fs.existsSync;
  if (!fm(path.join(staged, 'Contents', 'MacOS', exec))) throw fail('CC_UPDATE_CONTENT', '安装包里的 App 缺少可执行文件');
  try { verifySignature(staged, deps); } catch { throw fail('CC_UPDATE_SIGNATURE', '新版 App 的代码签名校验没有通过，已放弃'); }
}

// Prepare the swap for the already downloaded, manifest-verified DMG.
async function stage(current, appPath, deps = {}) {
  if (process.platform !== 'darwin' && !deps.anyPlatform) throw fail('CC_UPDATE_PLATFORM', '这个系统暂不支持原地更新');
  const target = assertInstallable(appPath, deps);
  const v = await update.check(current, deps.update || {});
  if (!v.available) return { ...v, staged: false };
  if (!v.path || !v.downloaded) throw fail('CC_UPDATE_NOT_DOWNLOADED', '请先下载并校验安装包');
  sweep(target.appPath, deps);
  const tag = `${(deps.now || Date.now)()}-${crypto.randomBytes(4).toString('hex')}`;
  const stagedPath = path.join(target.parent, `${STAGE_PREFIX}${tag}.app`);
  const backupPath = path.join(target.parent, `${BACKUP_PREFIX}${tag}.app`);
  if (!STAGED_RE.test(path.basename(stagedPath)) || !STAGED_RE.test(path.basename(backupPath))) throw fail('CC_UPDATE_PATH', '无法生成临时位置');
  const mount = attach(v.path, deps);
  try {
    const source = path.join(mount.mountPoint, 'CC Care.app');
    const st = fs.lstatSync(source);
    if (!st.isDirectory() || st.isSymbolicLink()) throw fail('CC_UPDATE_CONTENT', '安装包里没有 CC Care.app');
    // Check the copy on the read-only image before spending time on a full copy.
    assertStaged(source, v, deps);
    try {
      copyApp(source, stagedPath, deps);
      assertStaged(stagedPath, v, deps);
    } catch (e) {
      fs.rmSync(stagedPath, { recursive: true, force: true });
      throw e;
    }
  } finally {
    detach(mount, deps);
  }
  return {
    version: v.version,
    currentVersion: current,
    available: true,
    staged: true,
    appPath: target.appPath,
    stagedPath,
    backupPath,
    path: v.path,
  };
}

module.exports = { stage, sweep, assertInstallable, assertStaged, STAGED_RE, BUNDLE_ID };
