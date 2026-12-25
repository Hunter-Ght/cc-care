'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const update = require('../runtime/app-update.cjs');

// The real getter resolves to a response stream (no .json()); the fake does too, so a
// regression that treats it like fetch's Response (the 0.36.x bug) fails here.
function world(t, { version = '0.36.20', dmg = Buffer.from('dmg-bytes'), sign = true, draft = false, breakManifest = false, mountedImages = () => [], isPidAlive = () => false } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const other = crypto.generateKeyPairSync('ed25519');
  const asset = `CC-Care-${version}-macOS-arm64.dmg`;
  const manifest = Buffer.from(JSON.stringify({
    schema: 1,
    edition: 'open',
    channel: 'stable',
    version,
    asset,
    sha256: crypto.createHash('sha256').update(dmg).digest('hex'),
    size: dmg.length,
    minOS: '15.0',
    repository: update.repository,
  }));
  const sig = Buffer.from(crypto.sign(null, manifest, sign ? privateKey : other.privateKey).toString('base64') + '\n');
  const base = `https://github.com/${update.repository}/releases/download/v${version}/`;
  const files = {
    [base + 'update.json']: breakManifest ? Buffer.from('{') : manifest,
    [base + 'update.json.sig']: sig,
    [base + asset]: dmg,
  };
  const release = {
    tag_name: 'v' + version,
    draft,
    prerelease: false,
    assets: [['update.json', manifest], ['update.json.sig', sig], [asset, dmg]].map(([name, b], i) => ({
      name,
      size: b.length,
      url: `https://api.github.com/repos/${update.repository}/releases/assets/${i}`,
      browser_download_url: base + name,
    })),
  };
  const calls = [];
  const get = async (url, headers = {}) => {
    calls.push({ url, headers });
    if (url === `https://api.github.com/repos/${update.repository}/releases/latest`) {
      return Readable.from([Buffer.from(JSON.stringify(release))]);
    }
    if (files[url]) {
      assert.equal(headers.Accept, 'application/octet-stream', 'release files are fetched as binary data');
      return Object.assign(Readable.from([files[url]]), {statusCode:200, headers:{}});
    }
    throw Error('更新服务器返回 HTTP 404');
  };
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-upd-'));
  const old = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = old;
    fs.rmSync(home, { recursive: true, force: true });
  });
  return {
    deps: { get, publicKey: publicKey.export({ type: 'spki', format: 'pem' }), mountedImages, isPidAlive },
    calls,
    home,
    dmg,
    version,
    asset,
  };
}

function seedDmg(baseDir, ver, bytes = Buffer.from('fake-dmg-' + ver)) {
  const dir = path.join(baseDir, ver);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `CC-Care-${ver}-macOS-arm64.dmg`);
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  return file;
}

test('a newer public release is found, whatever the stream type of the response', async t => {
  const w = world(t);
  const r = await update.check('0.36.16', w.deps);
  assert.equal(r.available, true);
  assert.equal(r.version, '0.36.20');
  assert.equal(r.currentVersion, '0.36.16');
  assert.equal(r.path, undefined);
  assert.equal(r.cache.entries.length, 0);
});

test('an installed version that is newer than or equal to the public one is not an error and not an update', async t => {
  const w = world(t, { version: '0.36.16' });
  for (const current of ['0.36.16', '0.36.19', '0.37.0']) {
    const r = await update.check(current, w.deps);
    assert.equal(r.available, false);
    assert.equal(r.version, '0.36.16');
  }
});

test('prerelease comparison treats release as newer than prerelease of same version', async t => {
  const w = world(t, { version: '0.36.20-rc1' });
  const r = await update.check('0.36.20', w.deps);
  assert.equal(r.available, false);
});

test('download verifies size and SHA256, and stores the file privately in Caches', async t => {
  const w = world(t);
  const r = await update.download('0.36.16', w.deps);
  assert.equal(r.downloaded, true);
  assert.equal(r.reused, false);
  assert.deepEqual(fs.readFileSync(r.path), w.dmg);
  assert.equal(fs.statSync(r.path).mode & 0o777, 0o600);
  assert.ok(r.path.startsWith(path.join(w.home, 'Library', 'Caches', 'CC Care', 'updates')));
  assert.equal(r.cache.entries.length, 1);
  assert.equal(r.cache.totalBytes, w.dmg.length);

  const none = await update.download('0.36.20', w.deps);
  assert.equal(none.available, false);
  assert.equal(none.path, undefined);
});

test('check and download reuse a SHA256-verified local DMG without downloading again', async t => {
  const w = world(t);
  const first = await update.download('0.36.16', w.deps);
  assert.equal(first.reused, false);
  const dmgDownloadsAfterFirst = w.calls.filter(c => c.url.endsWith('.dmg')).length;
  assert.equal(dmgDownloadsAfterFirst, 1);

  const checked = await update.check('0.36.16', w.deps);
  assert.equal(checked.available, true);
  assert.equal(checked.path, first.path);
  assert.equal(checked.downloaded, true);
  assert.equal(checked.reused, true);

  const second = await update.download('0.36.16', w.deps);
  assert.equal(second.path, first.path);
  assert.equal(second.reused, true);
  assert.equal(w.calls.filter(c => c.url.endsWith('.dmg')).length, 1, 'must not re-download verified local DMG');
});

test('verified DMG in legacy Application Support directory is also reused', async t => {
  const w = world(t);
  const legacyFile = seedDmg(update.legacyRoot(), w.version, w.dmg);
  const checked = await update.check('0.36.16', w.deps);
  assert.equal(checked.path, legacyFile);
  assert.equal(checked.reused, true);
  assert.equal(checked.cache.entries[0].legacy, true);
});

test('a corrupted local DMG is not reused and is replaced on download unless mounted', async t => {
  const w = world(t);
  const corrupt = seedDmg(update.root(), w.version, Buffer.from('corrupt!!'));
  const checked = await update.check('0.36.16', w.deps);
  assert.equal(checked.path, undefined);

  await assert.rejects(
    update.download('0.36.16', { ...w.deps, mountedImages: () => [corrupt] }),
    /正在访达中挂载/
  );

  const repaired = await update.download('0.36.16', w.deps);
  assert.equal(repaired.reused, false);
  assert.deepEqual(fs.readFileSync(repaired.path), w.dmg);
});

test('obsolete cleanup removes installed/older versions across Caches and legacy dir, keeps newer versions and license', async t => {
  const w = world(t);
  const appSupportDir = path.join(w.home, 'Library', 'Application Support', 'CC Care');
  fs.mkdirSync(appSupportDir, { recursive: true, mode: 0o700 });
  const licenseFile = path.join(appSupportDir, 'license.json');
  fs.writeFileSync(licenseFile, '{"ok":true}', { mode: 0o600 });

  const oldLegacy = seedDmg(update.legacyRoot(), '0.36.19', Buffer.from('legacy-19'));
  const currentCached = seedDmg(update.root(), '0.36.20', Buffer.from('current-20'));
  const newerCached = seedDmg(update.root(), '0.36.21', Buffer.from('newer-21'));
  const deadTemp = path.join(update.root(), '0.36.21', '.download-999999');
  fs.writeFileSync(deadTemp, Buffer.from('partial'));

  const result = update.cleanup('0.36.20', { mode: 'obsolete', deps: w.deps });
  assert.equal(result.removed.length, 2);
  assert.equal(result.removedTempCount, 1);
  assert.equal(result.skippedMounted.length, 0);
  assert.equal(fs.existsSync(oldLegacy), false);
  assert.equal(fs.existsSync(update.legacyRoot()), false, 'empty legacy updates dir is removed');
  assert.equal(fs.existsSync(licenseFile), true, 'sibling license file in Application Support must never be touched');
  assert.equal(fs.existsSync(currentCached), false);
  assert.equal(fs.existsSync(deadTemp), false);
  assert.equal(fs.existsSync(newerCached), true, 'newer uninstalled DMG must be kept');
  assert.equal(result.cache.entries.length, 1);
  assert.equal(result.cache.entries[0].version, '0.36.21');
});

test('cleanup skips mounted DMGs, active downloads, and fails closed if mount check fails', async t => {
  const w = world(t);
  const mountedDmg = seedDmg(update.root(), '0.36.19', Buffer.from('mounted-19'));
  const freeDmg = seedDmg(update.root(), '0.36.18', Buffer.from('free-18'));
  const activeDir = path.join(update.root(), '0.36.17');
  fs.mkdirSync(activeDir, { recursive: true, mode: 0o700 });
  const activeTemp = path.join(activeDir, '.download-4242');
  fs.writeFileSync(activeTemp, Buffer.from('in-progress'));

  // Mount check failure -> fail closed, delete nothing
  const failedCheck = update.cleanup('0.36.20', {
    mode: 'obsolete',
    deps: { mountedImages: () => ({ ok: false }), isPidAlive: pid => pid === 4242 },
  });
  assert.equal(failedCheck.mountedCheckFailed, true);
  assert.equal(failedCheck.removed.length, 0);
  assert.equal(fs.existsSync(freeDmg), true);
  assert.equal(fs.existsSync(mountedDmg), true);

  // Mounted DMG skipped, free DMG deleted, active download preserved
  const normal = update.cleanup('0.36.20', {
    mode: 'obsolete',
    deps: { mountedImages: () => [mountedDmg], isPidAlive: pid => pid === 4242 },
  });
  assert.equal(normal.removed.length, 1);
  assert.equal(normal.removed[0].version, '0.36.18');
  assert.equal(normal.skippedMounted.length, 1);
  assert.equal(normal.skippedMounted[0].version, '0.36.19');
  assert.equal(fs.existsSync(freeDmg), false);
  assert.equal(fs.existsSync(mountedDmg), true);
  assert.equal(fs.existsSync(activeTemp), true);

  // Manual all-cleanup deletes newer unmounted DMGs while still skipping mounted ones
  const newerDmg = seedDmg(update.root(), '0.36.25', Buffer.from('newer-25'));
  const manual = update.cleanup('0.36.20', {
    mode: 'all',
    deps: { mountedImages: () => [mountedDmg], isPidAlive: pid => pid === 4242 },
  });
  assert.equal(manual.removed.length, 1);
  assert.equal(manual.removed[0].version, '0.36.25');
  assert.equal(manual.skippedMounted.length, 1);
  assert.equal(fs.existsSync(newerDmg), false);
  assert.equal(fs.existsSync(mountedDmg), true);
});

test('parseHdiutilPlist extracts image paths including XML entities', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>images</key><array>
  <dict><key>image-path</key><string>/Users/mac/Library/Caches/CC Care/updates/0.36.20/CC-Care-0.36.20-macOS-arm64.dmg</string></dict>
  <dict><key>image-path</key><string>/Users/a&amp;b/test.dmg</string></dict>
</array></dict></plist>`;
  assert.deepEqual(update.parseHdiutilPlist(xml), [
    '/Users/mac/Library/Caches/CC Care/updates/0.36.20/CC-Care-0.36.20-macOS-arm64.dmg',
    '/Users/a&b/test.dmg',
  ]);
});

test('a manifest signed by another key, a corrupt manifest or a draft release are refused', async t => {
  await assert.rejects(update.check('0.36.16', world(t, { sign: false }).deps), /签名校验失败/);
  await assert.rejects(update.check('0.36.16', world(t, { breakManifest: true }).deps), /签名|格式/);
  await assert.rejects(update.check('0.36.16', world(t, { draft: true }).deps), /不是稳定发行版/);
});

test('a DMG that differs from the signed manifest is rejected and leaves no file', async t => {
  const w = world(t);
  const good = w.deps.get;
  const bad = { ...w.deps, get: async (url, h) => (url.endsWith('.dmg') ? downloadResponse(200, [Buffer.from('tampered!')]) : good(url, h)) };
  await assert.rejects(update.download('0.36.16', bad), /SHA256|超出清单/);
  const dir = path.join(w.home, 'Library', 'Caches', 'CC Care', 'updates', '0.36.20');
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('an unreadable release response gives a plain message, an HTTP error is passed through', async t => {
  const w = world(t);
  await assert.rejects(update.check('0.36.16', { ...w.deps, get: async () => Readable.from([Buffer.from('<html>')]) }), /发行信息无法读取/);
  await assert.rejects(update.check('0.36.16', { ...w.deps, get: async () => { throw Error('更新服务器返回 HTTP 403'); } }), /HTTP 403/);
});

function downloadResponse(statusCode, body, headers = {}) {
  return Object.assign(Readable.from(body), { statusCode, headers });
}

function forDownload(w, respond, extra = {}) {
  return {
    ...w.deps,
    sleep: async () => {},
    ...extra,
    get: (url, headers) => url.endsWith('.dmg') ? respond(headers) : w.deps.get(url, headers),
  };
}

function seedPart(w, ver = w.version, bytes = w.dmg.subarray(0, 3)) {
  const dir = path.join(update.root(), ver);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const digest = crypto.createHash('sha256').update(w.dmg).digest('hex');
  const file = path.join(dir, `.download-${digest}.part`);
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  return file;
}

test('an interrupted transfer retries with Range and verifies the entire resumed DMG', async t => {
  const w = world(t);
  const offsets = [];
  const delays = [];
  const deps = forDownload(w, headers => {
    offsets.push(headers.Range);
    if (!headers.Range) {
      async function* interrupted() {
        yield w.dmg.subarray(0, 3);
        throw Object.assign(Error('socket disconnected'), { code: 'ECONNRESET' });
      }
      return downloadResponse(200, interrupted());
    }
    return downloadResponse(206, [w.dmg.subarray(3)], {
      'content-range': `bytes 3-${w.dmg.length - 1}/${w.dmg.length}`,
      'content-length': String(w.dmg.length - 3),
    });
  }, { sleep: async ms => { delays.push(ms); } });
  const r = await update.download('0.36.16', deps);
  assert.deepEqual(offsets, [undefined, 'bytes=3-']);
  assert.deepEqual(delays, [300]);
  assert.deepEqual(fs.readFileSync(r.path), w.dmg);
  assert.deepEqual(fs.readdirSync(path.dirname(r.path)), [w.asset]);
});

test('retry exhaustion preserves a partial DMG and a later full 200 response overwrites it', async t => {
  const w = world(t);
  let calls = 0;
  const deps = forDownload(w, () => {
    calls++;
    return downloadResponse(200, [w.dmg.subarray(0, 3)]);
  });
  await assert.rejects(update.download('0.36.16', deps), { code: 'CC_UPDATE_INCOMPLETE' });
  assert.equal(calls, 3);
  const dir = path.join(update.root(), w.version);
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^\.download-[a-f0-9]{64}\.part$/);
  assert.deepEqual(fs.readFileSync(path.join(dir, files[0])), w.dmg.subarray(0, 3));
  const r = await update.download('0.36.16', forDownload(w, ({ Range }) => {
    assert.equal(Range, 'bytes=3-');
    return downloadResponse(200, [w.dmg]);
  }));
  assert.deepEqual(fs.readFileSync(r.path), w.dmg);
  assert.deepEqual(fs.readdirSync(dir), [w.asset]);
});

test('invalid range, overlong response and digest mismatch leave no usable DMG or partial', async t => {
  const w = world(t), last = w.dmg.length - 1;
  for (const [makeResponse, reason] of [
    [() => downloadResponse(206, [w.dmg.subarray(3)], { 'content-range': `bytes 2-${last}/${w.dmg.length}` }), /Content-Range/],
    [() => downloadResponse(206, [w.dmg.subarray(3)], { 'content-range': `bytes 3-${last}/${w.dmg.length + 1}` }), /Content-Range/],
    [() => downloadResponse(200, [w.dmg], { 'content-length': String(w.dmg.length + 1) }), /清单不一致/],
    [() => downloadResponse(200, [Buffer.concat([w.dmg, Buffer.from('x')])]), /超出清单大小/],
    [() => downloadResponse(200, [Buffer.alloc(w.dmg.length)]), /SHA256/],
  ]) {
    const part = seedPart(w);
    await assert.rejects(update.download('0.36.16', forDownload(w, makeResponse)), reason);
    assert.deepEqual(fs.readdirSync(path.dirname(part)), []);
  }
});

test('cleanup removes stale or obsolete parts and preserves recent, busy, and linked paths', t => {
  const w = world(t, { isPidAlive: pid => pid === 4242 });
  const recent = seedPart(w);
  const stale = seedPart(w, '0.36.19');
  const obsolete = seedPart(w, '0.36.16');
  const busy = seedPart(w, '0.36.15');
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  fs.utimesSync(stale, old, old);
  fs.writeFileSync(path.join(path.dirname(busy), '.download-4242.lock'), '', { mode: 0o600 });
  fs.writeFileSync(path.join(path.dirname(stale), '.download-4243.lock'), '', { mode: 0o600 });
  const linked = seedPart(w, '0.36.14');
  fs.unlinkSync(linked);
  fs.symlinkSync(recent, linked);
  const r = update.cleanup('0.36.16', { deps: w.deps });
  assert.equal(r.removedTempCount, 2);
  assert.equal(r.removedBytes, 6);
  assert.ok(!fs.existsSync(stale) && !fs.existsSync(obsolete));
  assert.ok(fs.existsSync(recent) && fs.existsSync(busy));
  assert.ok(fs.lstatSync(linked).isSymbolicLink());
});

test('a second download and cleanup cannot touch a current writer or open a symlink', async t => {
  const w = world(t);
  const part = seedPart(w);
  let entered, resume;
  const loading = new Promise(resolve => { entered = resolve; });
  const paused = new Promise(resolve => { resume = resolve; });
  const transfer = update.download('0.36.16', forDownload(w, async () => {
    entered();
    await paused;
    return downloadResponse(200, [w.dmg]);
  }));
  try {
    await loading;
    await assert.rejects(update.download('0.36.16', w.deps), { code: 'CC_UPDATE_BUSY' });
    assert.equal(update.cleanup('0.36.16', { mode: 'all', deps: w.deps }).removedTempCount, 0);
    assert.deepEqual(fs.readFileSync(part), w.dmg.subarray(0, 3));
  } finally {
    resume();
    await transfer;
  }
  const target = path.join(path.dirname(part), w.asset);
  const outside = path.join(w.home, 'original');
  fs.renameSync(target, outside);
  fs.symlinkSync(outside, part);
  await assert.rejects(update.download('0.36.16', w.deps), { code: 'ELOOP' });
  assert.deepEqual(fs.readFileSync(outside), w.dmg);
});
