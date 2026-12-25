'use strict';
// One table of what each desktop feature can do on each platform.
//
// - available: implemented and accepted on a real machine of that platform.
// - preview:   implemented, unit tested, not yet accepted on a real machine.
// - unsupported: refused with a clear message instead of running code that
//   was written for another platform.
//
// macOS keeps every existing feature available. Windows starts as preview and a
// feature only becomes `available` after its real-machine acceptance is
// recorded (docs/windows/WINDOWS_BUILD_AND_TEST.md). The Windows packager reads
// `releaseReady('win32')`: while any core feature is not available, it can only
// build a preview installer that must not be sold.
const FEATURES = {
  environments: { label: '环境管理', darwin: 'available', win32: 'preview' },
  connection: { label: '出口节点与订阅', darwin: 'available', win32: 'preview' },
  protection: { label: '后台保护与出口核验', darwin: 'available', win32: 'preview' },
  // Windows needs a Windows port of the per-binary privacy verification and a
  // browser handoff before Claude may start: without the handoff a login would
  // open the default browser outside the protected route.
  claudeTerminal: { label: '在终端打开 Claude（普通模式）', darwin: 'available', win32: 'unsupported' },
  activation: { label: '商业版激活', darwin: 'available', win32: 'preview' },
  devAcceleration: { label: '开发下载加速', darwin: 'available', win32: 'preview' },
  localData: { label: '资料、备份与存储', darwin: 'available', win32: 'unsupported' },
  browser: { label: '专用 Firefox', darwin: 'available', win32: 'unsupported' },
  vscode: { label: '专用 VSCode 与插件', darwin: 'available', win32: 'unsupported' },
  programVersions: { label: 'Claude Code 版本管理', darwin: 'available', win32: 'unsupported' },
  strictNative: { label: '严控模式（Claude 只能连 Guard）', darwin: 'available', win32: 'unsupported' },
  strictContainer: { label: 'CLI 容器隔离', darwin: 'available', win32: 'unsupported' },
  sharedClash: { label: '接入日常 Clash 与 Mac 网络设置', darwin: 'available', win32: 'unsupported' },
  toolExits: { label: '其他 AI 工具出口', darwin: 'available', win32: 'unsupported' },
  appUpdate: { label: '应用内更新', darwin: 'available', win32: 'unsupported' },
  windowsAutostart: { label: '登录时打开 CC Care', darwin: 'unsupported', win32: 'preview' },
  // Withdrawn per-program WFP binding: it covered one executable only, cut off
  // the user's everyday Firefox and the same user could unbind it.
  windowsWfp: { label: 'Windows 按程序的 WFP 规则（已撤下）', darwin: 'unsupported', win32: 'unsupported' },
  keepawake: { label: '任务期间防休眠（macOS caffeinate）', darwin: 'available', win32: 'unsupported' },
  diagnostics: { label: '诊断信息', darwin: 'available', win32: 'unsupported' }
};

// Features a sellable Windows installer needs.
const RELEASE_CORE = ['environments', 'connection', 'protection', 'claudeTerminal', 'activation'];

const exact = {
  'platform-info': null,
  dashboard: 'protection', 'live-status': 'protection', ready: 'protection', 'region-check': 'protection',
  'region-enable': 'protection', 'region-status': 'protection', 'region-language-plan': 'protection',
  'region-language-apply': 'protection', 'protection-repair-plan': 'protection', 'protection-repair-apply': 'protection',
  'protection-dns-check': 'protection', 'service-transport-check': 'protection',
  'deployment-plan': 'protection', 'deployment-apply': 'protection', 'recovery-plan': 'protection',
  'recovery-apply': 'protection', 'remove-plan': 'protection', 'remove-apply': 'protection',
  'ensure-environment': 'environments', environments: 'environments', 'environment-switch-check': 'environments',
  profile: 'environments', draft: 'environments', history: 'environments',
  'profile-update-plan': 'environments', 'profile-update-apply': 'environments',
  nodes: 'connection', 'tls-diagnose': 'connection', 'node-certificate-trust': 'connection',
  'node-certificate-untrust': 'connection', 'exit-history': 'connection', 'exit-profile': 'connection',
  'exit-profile-check': 'connection',
  'terminal-open': 'claudeTerminal', 'account-login-terminal': 'claudeTerminal', 'account-status': 'claudeTerminal',
  'account-plan': 'claudeTerminal', 'account-apply': 'claudeTerminal',
  'isolation-audit': 'claudeTerminal', 'git-guard-inspect': 'claudeTerminal', 'git-guard-quarantine': 'claudeTerminal',
  'cli-network-sandbox-status': 'claudeTerminal', 'cli-network-sandbox-set': 'strictNative',
  'open-workspace': 'vscode', discover: 'diagnostics', diagnostic: 'diagnostics', 'legacy-guard-audit': 'sharedClash',
  'client-network-audit': 'sharedClash', 'isp-source-plan': 'sharedClash', 'profile-policy': 'sharedClash',
  'win-autostart': 'windowsAutostart'
};
const prefixes = [
  ['environment-', 'environments'], ['workflow-', 'protection'],
  ['private-', 'connection'], ['subscription-', 'connection'], ['transit-', 'connection'],
  ['dev-acceleration-', 'devAcceleration'],
  ['data-', 'localData'], ['storage-', 'localData'],
  ['browser-', 'browser'], ['firefox-update-', 'browser'],
  ['extension-', 'vscode'], ['program-', 'programVersions'],
  ['strict-', 'strictContainer'], ['vz-', 'strictContainer'], ['backend-migrate-', 'strictContainer'], ['container-cli-', 'strictContainer'], ['native-login-', 'strictContainer'], ['orca-', 'strictContainer'],
  ['clash-setup-', 'sharedClash'], ['party-repair-', 'sharedClash'], ['client-snapshot', 'sharedClash'],
  ['system-', 'sharedClash'], ['app-routing-', 'toolExits'], ['tool-exit-', 'toolExits'],
  ['app-update-', 'appUpdate'],
  ['keepawake-', 'keepawake'],
  ['exit-ip-lock-', 'connection'],
  ['wfp-', 'windowsWfp']
];

function featureOf(action) {
  if (Object.hasOwn(exact, action)) return exact[action];
  for (const [prefix, feature] of prefixes) if (String(action).startsWith(prefix)) return feature;
  return undefined;
}

function status(feature, platform = process.platform) {
  const f = FEATURES[feature];
  if (!f) return 'unsupported';
  return f[platform] || 'unsupported';
}

const platformName = p => (p === 'win32' ? 'Windows' : p === 'darwin' ? 'macOS' : p);

// Refuses an action whose feature this platform does not support. Unknown
// actions are refused on Windows (nothing written for macOS runs there by
// accident) and left to the dispatcher on macOS.
function assertAction(action, platform = process.platform) {
  const feature = featureOf(action);
  if (feature === null) return;
  if (feature === undefined) {
    if (platform === 'darwin') return;
    const e = Error(`${platformName(platform)} 版暂不支持这项操作`);
    e.code = 'CC_PLATFORM_UNSUPPORTED';
    throw e;
  }
  if (status(feature, platform) === 'unsupported') {
    const e = Error(`${platformName(platform)} 版暂不支持「${FEATURES[feature].label}」`);
    e.code = 'CC_PLATFORM_UNSUPPORTED';
    e.feature = feature;
    throw e;
  }
}

function report(platform = process.platform) {
  const features = Object.fromEntries(Object.entries(FEATURES).map(([id, f]) => [id, { label: f.label, status: status(id, platform) }]));
  const missing = RELEASE_CORE.filter(id => status(id, platform) !== 'available');
  return { schema: 1, platform, features, releaseCore: RELEASE_CORE, releaseReady: missing.length === 0, notReady: missing };
}

function releaseReady(platform = process.platform) {
  return report(platform).releaseReady;
}

module.exports = { FEATURES, RELEASE_CORE, featureOf, status, assertAction, report, releaseReady };
