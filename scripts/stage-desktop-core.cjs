'use strict';
// Deterministic staging and integrity manifest for the desktop runtime core.
// Third-party engines and licenses are staged separately, unchanged.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const spec = require('./desktop-distribution-files.json');
const digest = b => crypto.createHash('sha256').update(b).digest('hex');
const builderHash = () => digest(Buffer.concat([
  fs.readFileSync(__filename),
  fs.readFileSync(path.join(__dirname, 'desktop-distribution-files.json')),
  fs.readFileSync(path.join(__dirname, 'stage-stable-privacy.cjs')),
]));
function relative(file) {
  if (typeof file !== 'string' || path.isAbsolute(file) || file.split('/').some(x => !x || x === '..') || file.includes('\\')) {
    throw Error('Invalid distribution path');
  }
  return file;
}
function files(root) {
  return fs.readdirSync(root, { withFileTypes: true }).flatMap(e => {
    const file = path.join(root, e.name);
    if (e.isSymbolicLink()) throw Error('Distribution symlink refused');
    return e.isDirectory() ? files(file) : [file];
  });
}
function publicPackage(root) {
  const input = require(path.join(root, 'package.json')), out = {};
  for (const key of ['name', 'version', 'description', 'license', 'os', 'engines', 'dependencies', 'bundledDependencies']) {
    if (input[key] !== undefined) out[key] = input[key];
  }
  return out;
}
async function stage(root, dest, edition = 'open') {
  root = path.resolve(root); dest = path.resolve(dest);
  if (edition !== 'open' || dest === root || root.startsWith(dest + path.sep)) throw Error('Invalid distribution target');
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw Error('Distribution target must be empty');
  const selected = new Set(spec.files.map(relative)), inputs = {};
  for (const file of files(path.join(root, 'runtime'))) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    if (!selected.has(rel) && rel !== 'runtime/oauth-diagnostics.cjs') throw Error('Review new runtime file before distribution: ' + rel);
  }
  fs.mkdirSync(dest, { recursive: true });
  for (const file of selected) {
    const source = path.join(root, file);
    if (!fs.lstatSync(source).isFile()) throw Error('Distribution input must be a regular file');
    inputs[file] = digest(fs.readFileSync(source));
    const target = path.join(dest, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    fs.chmodSync(target, fs.statSync(source).mode & 0o777);
  }
  fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify(publicPackage(root), null, 2) + '\n');
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'npm-shrinkwrap.json')));
  for (const key of Object.keys(lock.packages || {})) if (lock.packages[key].dev) delete lock.packages[key];
  if (lock.packages?.['']) delete lock.packages[''].devDependencies;
  fs.writeFileSync(path.join(dest, 'npm-shrinkwrap.json'), JSON.stringify(lock, null, 2) + '\n');
  execFileSync(process.execPath, [path.join(__dirname, 'stage-stable-privacy.cjs'), dest]);
  const staged = {}; let totalBytes = 0;
  for (const file of selected) {
    if (!/\.(cjs|js)$/.test(file)) continue;
    const content = fs.readFileSync(path.join(dest, file));
    totalBytes += content.length;
    staged[file] = digest(content);
  }
  const report = {
    schema: 1,
    builderHash: builderHash(),
    edition,
    coreVersion: publicPackage(root).version,
    protection: 'integrity-manifest-v1',
    sourceMaps: false,
    inputs,
    staged,
    totalBytes,
  };
  fs.writeFileSync(path.join(dest, 'distribution.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}
function verify(dest, { sourceRoot = path.resolve(__dirname, '..') } = {}) {
  const r = JSON.parse(fs.readFileSync(path.join(dest, 'distribution.json'))), pkg = JSON.parse(fs.readFileSync(path.join(dest, 'package.json')));
  if (r.builderHash !== builderHash()) throw Error('Distribution build recipe changed; rebuild the App');
  if (r.schema !== 1 || r.edition !== 'open' || r.coreVersion !== pkg.version || r.protection !== 'integrity-manifest-v1' || r.sourceMaps !== false) {
    throw Error('Invalid desktop distribution or edition');
  }
  if (pkg.devDependencies || pkg.scripts || pkg.files) throw Error('Development package metadata must not ship');
  for (const file of spec.files) {
    if (r.inputs?.[file] !== digest(fs.readFileSync(path.join(sourceRoot, file)))) throw Error('Distribution input changed: ' + file);
    if (!/\.(?:cjs|js)$/.test(file) && digest(fs.readFileSync(path.join(dest, file))) !== r.inputs[file]) throw Error('Distribution data changed: ' + file);
  }
  const expected = spec.files.filter(f => /\.(cjs|js)$/.test(f)).sort();
  if (JSON.stringify(Object.keys(r.staged || {}).sort()) !== JSON.stringify(expected)) throw Error('Distribution code inventory mismatch');
  for (const file of expected) if (digest(fs.readFileSync(path.join(dest, file))) !== r.staged[file]) throw Error('Distribution code changed: ' + file);
  const allowed = new Set([...spec.files, 'package.json', 'npm-shrinkwrap.json', 'distribution.json', 'runtime/native/process-identity']);
  for (const file of files(dest)) {
    const rel = path.relative(dest, file).split(path.sep).join('/');
    if (/(?:^|\/)(?:\.git|\.env[^/]*|server|test|tests)(?:\/|$)|\.(?:pem|key|p12|pfx|map)$|\.dSYM\//i.test(rel)) {
      throw Error('Private/development file in distribution: ' + rel);
    }
    if (allowed.has(rel) && (/\.(?:cjs|js|json|md|c|sh)$/.test(rel) || rel === 'LICENSE') && /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(fs.readFileSync(file, 'utf8'))) {
      throw Error('Private signing material in distribution');
    }
    if (!allowed.has(rel) && !Object.keys(pkg.dependencies || {}).some(name => rel.startsWith('node_modules/' + name + '/')) && !rel.startsWith('engine/')) {
      throw Error('Unlisted distribution file: ' + rel);
    }
  }
  return r;
}
module.exports = { stage, verify };
if (require.main === module) {
  stage(path.resolve(__dirname, '..'), process.argv[2], process.argv[3] || 'open')
    .then(r => console.log(JSON.stringify({ edition: r.edition, files: Object.keys(r.staged).length, totalBytes: r.totalBytes })))
    .catch(e => { console.error(e.message); process.exitCode = 1; });
}
