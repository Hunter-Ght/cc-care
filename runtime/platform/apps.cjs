'use strict';
// Cross-platform app discovery, Windows Firefox anti-leak hardening preferences,
// Windows Clash client paths, and Windows credential path conventions.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function windowsEnv(env = process.env) {
  const home = env.USERPROFILE || os.homedir();
  return {
    home,
    localAppData: env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
    appData: env.APPDATA || path.join(home, 'AppData', 'Roaming'),
    programFiles: env.ProgramFiles || 'C:\\Program Files',
    programFilesX86: env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  };
}

function discoverWindowsApps(deps = {}) {
  const exists = deps.existsSync || fs.existsSync;
  const e = windowsEnv(deps.env);
  const firstExisting = list => list.find(p => p && exists(p)) || null;

  const vscode = firstExisting([
    path.join(e.localAppData, 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd'),
    path.join(e.programFiles, 'Microsoft VS Code', 'bin', 'code.cmd'),
    path.join(e.programFilesX86, 'Microsoft VS Code', 'bin', 'code.cmd')
  ]);
  const firefox = firstExisting([
    path.join(e.programFiles, 'Mozilla Firefox', 'firefox.exe'),
    path.join(e.programFilesX86, 'Mozilla Firefox', 'firefox.exe'),
    path.join(e.localAppData, 'Mozilla Firefox', 'firefox.exe')
  ]);
  const claude = firstExisting([
    path.join(e.localAppData, 'Programs', 'claude-code', 'claude.exe'),
    path.join(e.home, '.local', 'bin', 'claude.exe'),
    path.join(e.appData, 'npm', 'claude.cmd')
  ]);
  const clashClients = [
    { id: 'verge', name: 'Clash Verge', dir: path.join(e.appData, 'io.github.clash-verge-rev.clash-verge-rev') },
    { id: 'party', name: 'Clash Party', dir: path.join(e.appData, 'mihomo-party') },
    { id: 'flclash', name: 'FlClash', dir: path.join(e.appData, 'com.follow', 'clash') }
  ].map(c => ({ ...c, installed: exists(c.dir) }));

  return { vscode, firefox, claude, clashClients };
}

// Windows-specific Firefox anti-leak hardening preferences layered on top of browser.cjs.
// Neutralizes Windows SSPI/NTLM/Negotiate (lsass.exe outbound auth leaks), Win32 geolocation,
// Windows OS locale fallback, WPAD/PAC auto-discovery, and UNC SMB path leaks.
function windowsFirefoxPreferences() {
  return {
    'network.auth.use-sspi': false,
    'network.automatic-ntlm-auth.allow-proxies': false,
    'network.automatic-ntlm-auth.allow-non-fqdn': false,
    'network.negotiate-auth.allow-proxies': false,
    'network.negotiate-auth.allow-non-fqdn': false,
    'network.negotiate-auth.trusted-uris': '',
    'network.automatic-ntlm-auth.trusted-uris': '',
    'network.proxy.autoconfig_url': '',
    'geo.provider.use_win32': false,
    'geo.provider.ms-windows-location': false,
    'intl.regional_prefs.use_os_locales': false,
    'security.fileuri.strict_origin_policy': true,
    'browser.windows.jumpList.enabled': false,
    'widget.windows.window_occlusion_tracking.enabled': false
  };
}

function windowsCredentialPaths(configDir) {
  return {
    kind: 'file-acl',
    file: path.join(configDir, '.credentials.json'),
    note: 'Windows 版 Claude Code 凭据保存在本环境独立 .claude 目录（仅当前用户 NTFS ACL 可读写），不跨环境共享'
  };
}

module.exports = {
  windowsEnv,
  discoverWindowsApps,
  windowsFirefoxPreferences,
  windowsCredentialPaths
};
