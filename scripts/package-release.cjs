'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const out = path.join(root, 'dist'); fs.mkdirSync(out, { recursive: true });
execFileSync(process.execPath, [path.join(__dirname, 'check.cjs')], { stdio: 'inherit' });
const result = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', out], { cwd: root, encoding: 'utf8' }))[0];
const archive = path.join(out, result.filename);
const digest = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
fs.writeFileSync(archive + '.sha256', `${digest}  ${result.filename}\n`);
let sourceCommit = 'source-archive';
try { sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
const manifest = { schema: 1, version: require('../package.json').version, archive: result.filename, sha256: digest, node: '>=22', supportedTarget: 'macOS + local VSCode + bundled private Mihomo; optional Clash Verge/Party import or compatibility mode', targetMacAcceptance: 'required-not-yet-run', sourceCommit, localChangesIncluded: true };
// A separate full source bundle lets the deployment Agent inspect tests and history notes.
let sources;
try { sources = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean); } catch {
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).filter(e => !['node_modules', 'dist', '.git'].includes(e.name)).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.relative(root, path.join(dir, e.name))]);
  sources = walk(root);
}
sources = sources.filter(f => fs.existsSync(path.join(root, f)));
// Source archive for offline inspection and testing.
const sourceArchive = `cc-care-${manifest.version}-source.tgz`;
execFileSync('tar', ['-czf', path.join(out, sourceArchive), ...sources], { cwd: root });
const sourceHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(out, sourceArchive))).digest('hex');
fs.writeFileSync(path.join(out, sourceArchive + '.sha256'), `${sourceHash}  ${sourceArchive}\n`);
Object.assign(manifest, { sourceArchive, sourceSha256: sourceHash });
fs.writeFileSync(path.join(out, 'release.json'), JSON.stringify(manifest, null, 2) + '\n');
process.stdout.write(JSON.stringify(manifest, null, 2) + '\n');
