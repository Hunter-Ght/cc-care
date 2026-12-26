'use strict';
const { spawn } = require('node:child_process');
const { readConfig } = require('./config.js');

function fail(message) {
  process.stderr.write(`CC Care ACP preview: ${message}\n`);
  process.exitCode = 1;
}

if (process.argv.length !== 2) {
  fail('Only ordinary local tasks are supported. Remote, guest, account and other launch flags are not accepted.');
} else {
  try {
    const c = readConfig();
    const env = {};
    // The gateway owns its own environment isolation. Do not forward Cindy's
    // provider/account variables, OAuth credentials or arbitrary environment.
    for (const key of ['PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const route = c.agent ? ['--agent', c.agent] : ['--adapter', c.adapter, '--claude-executable', c.claudeExecutable];
    const child = spawn(c.node, [c.gateway, '--mode', 'restricted-v1', ...route, '--workspace', c.workspace, '--', ...c.agentArgs], {
      cwd: c.workspace,
      env,
      shell: false,
      stdio: 'inherit'
    });
    child.once('error', () => fail('Unable to start configured gateway.'));
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      process.on(signal, () => {
        child.kill(signal);
        // Let the gateway finish its own detached-agent group cleanup;
        // killing the gateway early could orphan its backend.
      });
    }
    child.once('close', (code, signal) => {
      process.exitCode = code ?? (signal ? 1 : 0);
    });
  } catch {
    fail('No valid config.local.json. Create and review it from config.example.json.');
  }
}
