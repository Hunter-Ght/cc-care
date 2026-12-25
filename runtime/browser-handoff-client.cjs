'use strict';
// Internal helper. URL bytes are received on stdin by the interception hook.
// BROWSER-compatible callers may pass one URL; it is never logged or persisted.
const cfg = require('./config.cjs');
async function main() {
  const home = process.env.CAC_BROWSER_HANDOFF_HOME;
  const name = process.env.CAC_BROWSER_HANDOFF_NAME;
  const hash = process.env.CAC_BROWSER_HANDOFF_HASH;
  if (!home || !name || !hash) throw Error('Missing browser handoff');
  process.env.CAC_HOME = home;
  const c = cfg.load(name);
  if (cfg.fingerprint(c) !== hash || !c.browser) throw Error('Browser profile changed or is missing');
  let target = '';
  if (process.argv.length === 3) target = process.argv[2];
  else if (process.argv.length === 2) {
    for await (const chunk of process.stdin) { target += chunk; if (target.length > 16384) throw Error('Invalid target'); }
  } else throw Error('Invalid target');
  // Never launch Firefox as a descendant of the sandboxed Claude process.
  await require('./browser-broker.cjs').request(target);
}
main().catch(() => { process.stderr.write('CAC: 专用浏览器未能打开。已阻止调用系统默认浏览器，请在 CAC 检查浏览器和网络。\n'); process.exitCode = 1; });
