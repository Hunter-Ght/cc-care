'use strict';
// POSIX ownership and permission bits as the rest of the runtime checks them.
//
// macOS: exactly process.getuid() and stat.mode, so every existing check is
// unchanged.
//
// Windows has neither: Node reports uid 0 and mode 0o666/0o777 for everything.
// There, privacy comes from the CAC home directory's protected NTFS DACL (only
// the current user, SYSTEM and Administrators, inherited by everything below,
// verified by the bundled helper). Once that is verified, files inside CAC home
// are reported as owner-only (0o600 files, 0o700 directories) so the existing
// "no group/other bits" and "same owner" checks keep their meaning. If the
// home DACL cannot be verified, every check that asks for the mode refuses.
const fs = require('node:fs'), path = require('node:path');
const isWin = () => process.platform === 'win32';

let verifiedHome = null;
function assertHomePrivate() {
  const home = require('../config.cjs').home();
  if (verifiedHome === home) return;
  const acl = require('./fs-acl.cjs');
  if (!fs.existsSync(home)) fs.mkdirSync(home, { recursive: true });
  const st = fs.lstatSync(home);
  if (st.isSymbolicLink() || !st.isDirectory()) throw Error('CC Care 数据目录不能是链接或文件');
  // Verify; set the protected DACL only when it is not in place yet (setting it
  // re-propagates through the whole tree), then verify again independently.
  try { acl.verifyPrivatePath(home, {}, { requireProtected: true }); }
  catch { acl.protectPrivatePath(home); acl.verifyPrivatePath(home, {}, { requireProtected: true }); }
  verifiedHome = home;
}

function uid() {
  return isWin() ? 0 : process.getuid();
}

function mode(stat) {
  if (!isWin()) return stat.mode;
  assertHomePrivate();
  const big = typeof stat.mode === 'bigint';
  const type = stat.isDirectory() ? 0o040000 : stat.isFile() ? 0o100000 : 0;
  const perm = stat.isDirectory() ? 0o700 : 0o600;
  return big ? BigInt(type | perm) : (type | perm);
}

function resetForTests() { verifiedHome = null; }

module.exports = { uid, mode, assertHomePrivate, resetForTests };
