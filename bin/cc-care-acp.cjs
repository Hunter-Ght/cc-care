#!/usr/bin/env node
'use strict';
if (Number(process.versions.node.split('.')[0]) < 22) {
  process.stderr.write('CC Care ACP requires Node.js 22+\n');
  process.exitCode = 1;
} else {
  Promise.resolve().then(() => require('../runtime/acp-launch.cjs').entry(process.argv.slice(2))).then(code => {
    process.exitCode = code;
  }).catch(error => {
    process.stderr.write('CC Care ACP: ' + String(error.message).split(/\r?\n/, 1)[0] + '\n');
    process.exitCode = 1;
  });
}
