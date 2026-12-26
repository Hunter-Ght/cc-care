'use strict';
const { spawn } = require('node:child_process');
const { command, environment } = require('./installed-app.cjs');

function run() {
  // Cross-machine projects and restricted host-tool sessions need a separate
  // Cindy integration. They cannot be interpreted as a local project.
  if (process.argv.length !== 2) throw Error('CC Care ACP only supports ordinary local project tasks.');
  const { executable, cli } = command();
  const child = spawn(executable, [cli, 'acp'], { stdio: ['pipe', 'pipe', 'pipe'], env: environment() });
  process.stdin.pipe(child.stdin);
  child.stdin.on('error', () => process.stdin.pause());
  child.stdout.pipe(process.stdout, { end: false });
  child.stderr.pipe(process.stderr, { end: false });
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  const stop = () => {
    process.stdin.pause();
    child.stdin.end();
    child.kill('SIGTERM');
  };
  for (const signal of signals) process.on(signal, stop);
  process.stdout.on('error', stop);
  child.on('error', () => process.stderr.write('无法启动 CC Care。请安装支持 ACP 的 CC Care 版本。\n'));
  child.on('close', (code, signal) => {
    process.stdin.pause();
    for (const name of signals) process.off(name, stop);
    process.stdout.off('error', stop);
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}

try { run(); }
catch {
  process.stderr.write('CC Care ACP 仅支持本机项目，请先安装支持 ACP 的 macOS 版 CC Care。\n');
  process.exitCode = 1;
}
