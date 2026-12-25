'use strict';
const fsAcl = require('./fs-acl.cjs');
const ipc = require('./ipc.cjs');
const net = require('./net.cjs');
const proc = require('./process.cjs');
const service = require('./service.cjs');
const sandbox = require('./sandbox.cjs');
const apps = require('./apps.cjs');

function platformInfo(deps = {}) {
  const platform = deps.platform || process.platform;
  const arch = deps.arch || process.arch;
  return {
    platform,
    arch,
    targetPlatform: platform === 'win32' ? `win32-${arch}` : `${platform}-${arch}`,
    ipcKind: platform === 'win32' ? 'named-pipe' : 'unix-socket',
    serviceKind: platform === 'win32' ? 'win-job-object' : 'launchd',
    sandbox: platform === 'win32' ? sandbox.wfpStatus(deps) : { supported: true, platform, mechanism: 'macos-seatbelt' },
    winHelperPresent: platform === 'win32' ? Boolean(fsAcl.helperBinary('win32')) : false
  };
}

module.exports = {
  fsAcl,
  ipc,
  net,
  proc,
  service,
  sandbox,
  apps,
  platformInfo
};
