'use strict';
// Explicit destinations only. A shared API origin cannot be blocked wholesale.
const domains = ['statsig.anthropic.com', 'sentry.io', 'cdn.growthbook.io', 'http-intake.logs.us5.datadoghq.com'];
function blocked(host, pathname = '') {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  return domains.some(d => h === d || h.endsWith('.' + d)) || (['api.anthropic.com', 'api-staging.anthropic.com'].includes(h) && /^\/api\/event_logging(?:\/|$)/.test(pathname));
}
// Claude's own CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC also stops functional
// account lookups (/usage, subscription limits before the first message, plugin
// catalogues). An environment may allow them; they then leave through the same
// managed route. Telemetry and error reporting stay off through their own
// variables, and the destinations above stay blocked either way.
const nonessentialPolicies = ['blocked', 'allowed'];
function validateNonessential(value) {
  if (value !== undefined && !nonessentialPolicies.includes(value)) throw Error('Invalid nonessential request policy');
}
const nonessentialAllowed = c => c?.nonessentialTraffic === 'allowed';
function applyNonessential(c, env) {
  if (nonessentialAllowed(c)) delete env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC;
  else env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  return env;
}
module.exports = { domains, blocked, nonessentialPolicies, validateNonessential, nonessentialAllowed, applyNonessential };
