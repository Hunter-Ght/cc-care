'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { home, hash } = require('./config.cjs');
const root = path.join(__dirname, '..');
function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]).sort();
}
function identity() {
  const sources = ['runtime', 'bin'].flatMap(d => files(path.join(root, d))).concat(['package.json', 'npm-shrinkwrap.json', 'src/fingerprint-hook.js'].map(f => path.join(root, f)));
  const engine=path.join(root,'engine','manifest.json');if(fs.existsSync(engine))sources.push(engine);
  return `${require('../package.json').version}-${hash(sources.map(f => path.relative(root, f) + '\0' + fs.readFileSync(f, 'utf8')).join('\0')).slice(0, 16)}`;
}
function runtimeEntry() { return path.join(home(), 'releases', identity(), 'bin', 'cac.cjs'); }
function dependencyRoot(name) {
  let dir = path.dirname(require.resolve(name));
  while (path.dirname(dir) !== dir) {
    const manifest = path.join(dir, 'package.json');
    if (fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, 'utf8')).name === name) return dir;
    dir = path.dirname(dir);
  }
  throw Error('Cannot locate runtime dependency');
}
function materialize() {
  const destination = path.dirname(path.dirname(runtimeEntry()));
  if (fs.existsSync(path.join(destination, '.complete'))) return destination;
  fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
  const stage = `${destination}.stage-${process.pid}-${Date.now()}`;
  fs.mkdirSync(stage, { mode: 0o700 });
  try {
    for (const name of ['runtime', 'bin', 'package.json', 'npm-shrinkwrap.json', 'src/fingerprint-hook.js']) fs.cpSync(path.join(root, name), path.join(stage, name), { recursive: true });
    // The network engine is the large part; clone it from the App runtime (APFS shares the blocks).
    const engine=path.join(root,'engine');if(fs.existsSync(engine))require('./clone-copy.cjs').tree(engine,path.join(stage,'engine'));
    for (const dependency of ['yaml', 'jsonc-parser']) fs.cpSync(dependencyRoot(dependency), path.join(stage, 'node_modules', dependency), { recursive: true });
    fs.writeFileSync(path.join(stage, '.complete'), identity() + '\n', { mode: 0o600 });
    fs.renameSync(stage, destination);
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  return destination;
}
module.exports = { identity, runtimeEntry, materialize };
