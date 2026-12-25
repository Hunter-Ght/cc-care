'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { home, profiles, envDir, writeJSON, load } = require('./config.cjs');
const bucket = 'https://storage.googleapis.com/claude-code-dist-86c565f3-f756-42ad-8dfa-d59b1c096819/claude-code-releases';
function valid(v) { if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9._-]+)?$/.test(v || '')) throw Error('Invalid Claude version'); return v; }
function list() { const dir = path.join(home(), 'versions'); return fs.existsSync(dir) ? fs.readdirSync(dir).filter(v => /^\d+\.\d+\.\d+/.test(v) && fs.existsSync(path.join(dir, v, 'claude'))) : []; }
// Same trust as every other CC Care download (tls-trust.cjs): Node's bundled
// roots plus the Mac's. No redirects; the binary is still checksum-verified.
function get(url, ms = 15000, deps = {}) {
  const trust = require('./tls-trust.cjs'); const verification = (deps.tlsOptions || (() => trust.options({}, { scope: 'download', message: '无法读取 Claude 下载所需的系统信任证书；没有跳过 HTTPS 校验' })))();
  return new Promise((resolve, reject) => {
    const req = (deps.request || require('node:https').get)(url, { ...verification, agent: false, headers: { 'Accept-Encoding': 'identity' } }, res => {
      if (res.statusCode !== 200) { res.resume(); reject(Error(`Claude download HTTP ${res.statusCode}`)); return; }
      const text = () => new Promise((ok, fail) => { let body = ''; res.setEncoding('utf8'); res.on('data', c => { body += c; if (body.length > 1048576) req.destroy(Error('Claude download metadata too large')); }); res.on('end', () => ok(body)); res.on('error', fail); });
      resolve({ stream: res, text, json: async () => JSON.parse(await text()) });
    });
    req.setTimeout(ms, () => req.destroy(Error('Claude download timeout')));
    req.on('error', error => reject(trust.failure(error, 'download', new URL(url).hostname)));
  });
}
async function install(version, deps = {}) {
  const download = deps.get || get;
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch)) throw Error('Managed downloader currently supports macOS arm64/x64');
  const v = valid(version === 'latest' ? (await (await download(`${bucket}/latest`)).text()).trim() : version);
  const dir = path.join(home(), 'versions', v); const binary = path.join(dir, 'claude');
  if (fs.existsSync(binary)) return { version: v, binary, changed: false };
  const manifest = await (await download(`${bucket}/${v}/manifest.json`)).json();
  const platform = `darwin-${process.arch}`; const checksum = manifest.platforms?.[platform]?.checksum;
  if (!/^[a-f0-9]{64}$/i.test(checksum || '')) throw Error('Missing platform checksum');
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(path.join(path.dirname(dir), `.download-${v}-`));
  try {
    const r = await download(`${bucket}/${v}/${platform}/claude`, 180000); const digest = crypto.createHash('sha256');
    const hashing = new Transform({ transform(chunk, _encoding, callback) { digest.update(chunk); callback(null, chunk); } });
    const output = path.join(stage, 'claude'); await pipeline(r.stream, hashing, fs.createWriteStream(output, { mode: 0o700 }));
    if (digest.digest('hex') !== checksum.toLowerCase()) throw Error('Claude checksum mismatch');
    fs.renameSync(stage, dir); return { version: v, binary, changed: true };
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}
function pin(n, version) { const v = valid(version); const c = load(n); const binary = path.join(home(), 'versions', v, 'claude'); fs.accessSync(binary, fs.constants.X_OK); c.binary = binary; c.binaryPolicy = 'managed'; writeJSON(path.join(envDir(n), 'managed.json'), c); return { name: n, version: v, restartGuardRequired: c.mode === 'guarded' }; }
function uninstall(version) { const v = valid(version); const binary = path.join(home(), 'versions', v, 'claude'); if (profiles().some(c => c.binary === binary)) throw Error('Version is still referenced by a managed profile'); const legacy = path.join(home(), 'envs'); if (fs.existsSync(legacy) && fs.readdirSync(legacy).some(n => { const f = path.join(legacy, n, 'version'); return fs.existsSync(f) && fs.readFileSync(f, 'utf8').trim() === v; })) throw Error('Version is still referenced by a legacy profile'); fs.rmSync(path.join(home(), 'versions', v), { recursive: true }); return { removed: v }; }
module.exports = { valid, list, install, pin, uninstall, get, bucket };
