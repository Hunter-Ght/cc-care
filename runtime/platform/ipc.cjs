'use strict';
// Cross-platform control-plane IPC endpoint for private Mihomo:
// - macOS/POSIX: owner-only Unix domain socket (<envDir>/private-engine/control.sock)
// - Windows: local-only Named Pipe (\\.\pipe\cccare-<env>-ctl), natively supported by
//   both Mihomo (-ext-ctl-pipe / external-controller-pipe) and Node.js http.request({ socketPath }).
const path = require('node:path');

function pipeName(envName) {
  return `\\\\.\\pipe\\cccare-${envName}-ctl`;
}

function controlEndpoint(envName, engineBaseDir, platform = process.platform) {
  if (platform === 'win32') {
    const pipe = pipeName(envName);
    return {
      kind: 'named-pipe',
      socketPath: pipe,
      configKey: 'external-controller-pipe',
      cliFlag: '-ext-ctl-pipe'
    };
  }
  const sock = path.join(engineBaseDir, 'control.sock');
  return {
    kind: 'unix-socket',
    socketPath: sock,
    configKey: 'external-controller-unix',
    cliFlag: '-ext-ctl-unix'
  };
}

function validateControlEndpoint(envName, engineBaseDir, controller, platform = process.platform) {
  const expected = controlEndpoint(envName, engineBaseDir, platform);
  if (platform === 'win32') {
    if (controller?.socketPath !== expected.socketPath || controller?.secretFile || controller?.url) {
      throw Error('专用代理 Windows Named Pipe 控制接口无效');
    }
    return expected;
  }
  if (Buffer.byteLength(expected.socketPath) > 100 || controller?.socketPath !== expected.socketPath || controller?.secretFile || controller?.url) {
    throw Error('专用代理控制接口无效或路径过长');
  }
  return expected;
}

function applyControlConfig(config, c, platform = process.platform) {
  const socketPath = c?.controller?.socketPath;
  if (!socketPath) return config;
  const next = { ...config, 'external-controller': '' };
  if (platform === 'win32' || socketPath.startsWith('\\\\.\\pipe\\')) {
    delete next['external-controller-unix'];
    next['external-controller-pipe'] = socketPath;
  } else {
    delete next['external-controller-pipe'];
    next['external-controller-unix'] = socketPath;
  }
  return next;
}

function engineArgs(c, baseDir, configFile, platform = process.platform) {
  const isPipe = platform === 'win32' || String(c?.controller?.socketPath || '').startsWith('\\\\.\\pipe\\');
  return [
    '-d', baseDir,
    '-f', configFile,
    isPipe ? '-ext-ctl-pipe' : '-ext-ctl-unix',
    c.controller.socketPath
  ];
}

module.exports = {
  pipeName,
  controlEndpoint,
  validateControlEndpoint,
  applyControlConfig,
  engineArgs
};
