'use strict';
const path = require('node:path'), fs = require('node:fs'), { execFileSync } = require('node:child_process');
function verify(app) {
  const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }));
  if (info.CCCareEdition !== 'open') throw Error('Unexpected desktop edition: ' + info.CCCareEdition);
  const record = require('./stage-desktop-core.cjs').verify(path.join(app, 'Contents/Resources/core'));
  if (record.edition !== info.CCCareEdition) throw Error('App and distribution edition mismatch');
  for (const name of ['Help/本地签名与分发.md']) {
    if (fs.existsSync(path.join(app, 'Contents/Resources', name))) throw Error('Development-only help must not ship');
  }
  return record;
}
module.exports = { verify };
if (require.main === module) {
  try {
    const r = verify(path.resolve(process.argv[2] || 'dist/CC Care.app'));
    console.log('Desktop distribution verified: ' + r.edition);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
