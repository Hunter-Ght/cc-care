'use strict';
// Native compiled Bun resolves bare package names differently in an external
// preload. Use only the two dependencies shipped beside this exact core. A
// missing bundled dependency must fail; never search global or parent packages.
const path = require('node:path');
function dependency(name) {
  let entry;
  if (name === 'yaml') entry = path.join(__dirname, '..', 'node_modules', 'yaml', 'dist', 'index.js');
  else if (name === 'jsonc-parser') entry = path.join(__dirname, '..', 'node_modules', 'jsonc-parser', 'lib', 'umd', 'main.js');
  else throw Error('Unsupported bundled dependency');
  return require(entry);
}
module.exports = dependency;
