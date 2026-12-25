'use strict';

// Connection changes must not implicitly change the user's daily network.
function modifiesClientNetwork(policy) {
  return Boolean(policy && (policy.ipv6 !== 'preserve' || policy.dns?.mode !== 'preserve'));
}
function ordinarySetup(input, current = null) {
  if (input.policy || modifiesClientNetwork(current?.networkPolicy)) {
    throw Error('普通接入不修改整个 Clash 的 DNS / IPv6。请先单独核对并恢复旧网络策略，或迁移到专用连接；不会悄悄关闭已有保护。');
  }
}
// container: the Linux Claude runs in this environment's isolated container,
// whose hostname, MAC and machine-id are its own; the macOS preload does not
// apply there, so only its verification is waived. Region and browser stay.
function managedEntry(c, { container = false } = {}) {
  if (c.mode !== 'guarded') return;
  if (!container && c.privacy?.mode !== 'verified') throw Error('受管 Claude 需要先验证并启用设备信息保护；不会以较弱模式启动');
  if (c.region?.mode !== 'exit-ip') throw Error('受管 Claude 需要先准备出口时区与语言保护');
  if (!c.browser) throw Error('请先准备专用 Firefox 和登录转交；不会调用系统默认浏览器');
  require('./browser.cjs').validate(c.browser);
}
function describe(c) {
  const claudeBackend = (() => { try { return require('./strict-container.cjs').backend(c.name); } catch { return 'native'; } })();
  return {
    schema: 1, backend: c.engine ? 'private' : 'shared',
    claudeBackend,
    privateDNS: Boolean(c.engine), dailyClashModifiedByConnection: !c.engine,
    sharedNetworkPolicy: modifiesClientNetwork(c.networkPolicy),
    identityConfigured: c.privacy?.mode === 'verified' || claudeBackend === 'container',
    regionConfigured: c.region?.mode === 'exit-ip',
    dedicatedBrowserConfigured: Boolean(c.browser),
    backendControllerRestriction: c.mode === 'guarded' ? 'macOS-sandbox-at-launch' : 'not-enabled',
    evidence: 'configuration-only', fullSystemFirewall: false,
    accountUnlinkabilityGuaranteed: false, authenticatedAcceptance: false
  };
}

// Self-contained: embedded in our generated hook, AFTER existing user hooks run.
// Compare every field except the exact listener/group owned by this environment.
function clientBoundary(value, listenerName, groupName, reviewedGlobalPolicy) {
  const copy = JSON.parse(JSON.stringify(value));
  copy.listeners = (copy.listeners || []).filter(x => x.name !== listenerName);
  copy['proxy-groups'] = (copy['proxy-groups'] || []).filter(x => x.name !== groupName);
  if (reviewedGlobalPolicy) for (const key of ['dns', 'ipv6', 'tun']) delete copy[key];
  function canonical(v) {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])]));
    return v;
  }
  return JSON.stringify(canonical(copy));
}
module.exports = {modifiesClientNetwork, ordinarySetup, managedEntry, describe, clientBoundary};
