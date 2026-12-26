'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');
function walk(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]); }
for (const file of ['runtime', 'bin', 'test', 'scripts', 'integrations'].flatMap(d => fs.existsSync(path.join(root, d)) ? walk(path.join(root, d)) : []).filter(f => f.endsWith('.cjs') || (f.includes(path.sep + 'integrations' + path.sep) && f.endsWith('.js')))) execFileSync(process.execPath, ['--check', file]);
for (const file of ['cac', 'legacy/cac-legacy', 'legacy/build.sh']) execFileSync('bash', ['-n', path.join(root, file)]);
JSON.parse(fs.readFileSync(path.join(root, 'examples/config.example.json')));
for (const mode of ['strict', 'fallback', 'preserve']) require('../runtime/network-policy.cjs').validatePolicy(JSON.parse(fs.readFileSync(path.join(root, `examples/network-policy.${mode}.example.json`))));
process.stdout.write('Runtime, tests, launchers and example configuration checked.\n');
