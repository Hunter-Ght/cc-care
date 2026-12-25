'use strict';
// Cross-platform private file permissions, symlink/reparse guards, and NTFS ACL protection.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

const isWin = (platform = process.platform) => platform === 'win32';

function helperBinary(platform = process.platform) {
  if (!isWin(platform)) return null;
  // The installed App always uses its own bundled helper; an environment
  // variable can only supply one to a source checkout or test run.
  const bundled = path.join(__dirname, '..', 'native', 'cccare-win-helper.exe');
  if (fs.existsSync(bundled)) return bundled;
  if (process.env.CAC_WIN_HELPER && path.isAbsolute(process.env.CAC_WIN_HELPER)) return process.env.CAC_WIN_HELPER;
  return null;
}

// Executable file name for a bundled program (`mihomo` -> `mihomo.exe` on Windows).
function exeName(base, platform = process.platform) {
  return isWin(platform) ? base + '.exe' : base;
}

function openFlagsReadNoFollow(platform = process.platform) {
  const noFollow = !isWin(platform) && typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  return fs.constants.O_RDONLY | noFollow;
}

function isStatPrivate(stat, platform = process.platform) {
  if (!stat) return false;
  if (isWin(platform)) {
    // Windows NTFS permissions are not represented by POSIX mode bits (0o666/0o777).
    // Ownership and non-reparse enforcement is handled by verifyPrivatePath / verify-acl.
    return !stat.isSymbolicLink?.();
  }
  if (stat.isSymbolicLink?.()) return false;
  const mode = typeof stat.mode === 'bigint' ? Number(stat.mode & 0o777n) : (stat.mode & 0o777);
  if (mode & 0o077) return false;
  if (typeof process.getuid === 'function') {
    const uid = typeof stat.uid === 'bigint' ? Number(stat.uid) : stat.uid;
    if (uid !== process.getuid()) return false;
  }
  return true;
}

function isExecutableFile(stat, platform = process.platform) {
  if (!stat || !stat.isFile()) return false;
  if (isWin(platform)) return true;
  const mode = typeof stat.mode === 'bigint' ? Number(stat.mode & 0o777n) : (stat.mode & 0o777);
  return !(mode & 0o022) && Boolean(mode & 0o111);
}

function protectPrivatePath(target, deps = {}) {
  const platform = deps.platform || process.platform;
  if (!isWin(platform)) {
    try {
      const st = fs.lstatSync(target);
      fs.chmodSync(target, st.isDirectory() ? 0o700 : 0o600);
    } catch {}
    return { protected: true, mechanism: 'posix-mode' };
  }
  const bin = deps.helper ?? helperBinary(platform);
  if (!bin) throw Error('缺少 Windows 权限组件 cccare-win-helper.exe，无法保护私有文件；请重新安装 CC Care');
  const run = deps.execFileSync || cp.execFileSync;
  const out = run(bin, ['protect-acl', target], {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const parsed = JSON.parse(out);
  if (!parsed?.ok) throw Error('Windows NTFS 私有权限设置失败');
  return { protected: true, mechanism: 'ntfs-dacl', ownerSid: parsed.ownerSid };
}

const verifiedCache = new Map();

function verifyPrivatePath(target, deps = {}, { requireProtected = false } = {}) {
  const platform = deps.platform || process.platform;
  const st = fs.lstatSync(target);
  if (st.isSymbolicLink()) throw Error('私有路径不能是符号链接');
  if (!isWin(platform)) {
    if (!isStatPrivate(st, platform)) throw Error('私有文件归属或权限异常');
    return { ok: true, mechanism: 'posix-mode' };
  }
  const bin = deps.helper ?? helperBinary(platform);
  if (!bin) throw Error('缺少 Windows 权限组件 cccare-win-helper.exe，无法核验私有文件；请重新安装 CC Care');
  const key = `${target}:${requireProtected}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  const now = Date.now();
  const cached = verifiedCache.get(key);
  if (cached && now - cached < 5000) return { ok: true, mechanism: 'ntfs-dacl-cached' };
  const run = deps.execFileSync || cp.execFileSync;
  const out = run(bin, ['verify-acl', target, ...(requireProtected ? ['--protected'] : [])], {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const parsed = JSON.parse(out);
  if (!parsed?.ok || parsed.reparse) throw Error('Windows 私有文件 ACL 或重解析点校验失败');
  verifiedCache.set(key, now);
  if (verifiedCache.size > 128) verifiedCache.delete(verifiedCache.keys().next().value);
  return { ok: true, mechanism: 'ntfs-dacl', ownerSid: parsed.ownerSid };
}

module.exports = {
  isWin,
  helperBinary,
  openFlagsReadNoFollow,
  isStatPrivate,
  isExecutableFile,
  exeName,
  protectPrivatePath,
  verifyPrivatePath
};
