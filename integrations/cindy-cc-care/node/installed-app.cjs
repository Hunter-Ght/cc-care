'use strict';
const path = require('node:path');
const fs = require('node:fs');

function command() {
  if (process.platform !== 'darwin') throw Error('CC Care ACP requires the macOS app.');
  const resources = '/Applications/CC Care.app/Contents/Resources';
  const executable = path.join(resources, 'node');
  const cli = path.join(resources, 'core', 'bin', 'cac.cjs');
  fs.accessSync(executable, fs.constants.X_OK);
  fs.accessSync(cli, fs.constants.R_OK);
  return { executable, cli };
}

function environment() {
  return { HOME: require('node:os').homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' };
}

module.exports = { command, environment };
