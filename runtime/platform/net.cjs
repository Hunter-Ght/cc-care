'use strict';
// Cross-platform physical NIC discovery and scoped route verification.
// Rejects Clash TUN / Wintun / WireGuard / TAP / Hyper-V / Tailscale virtual links on both platforms.
const os = require('node:os');
const net = require('node:net');
const cp = require('node:child_process');
const { helperBinary } = require('./fs-acl.cjs');

const DARWIN_OUTER_INTERFACE = /^(?:en|ppp)[0-9]+$/;
const WIN_VIRTUAL_ADAPTER = /(?:wintun|wireguard|tap-windows|\btap\b|\btun\b|tailscale|zerotier|vethernet|hyper-v|vmware|virtualbox|vbox|bluetooth|loopback|clash|mihomo|sing-box|nekoray|shadowsocks|v2ray|openvpn|nordlynx|warp|cloudflare|teredo|isatap|6to4|kernel debug|miniport|npcap)/i;

const usableIPv4 = r =>
  (r.family === 'IPv4' || r.family === 4) &&
  !r.internal &&
  net.isIP(r.address) === 4 &&
  !r.address.startsWith('169.254.') &&
  !r.address.startsWith('198.18.') &&
  !r.address.startsWith('198.19.');

function isValidOuterInterfaceName(name, platform = process.platform) {
  if (typeof name !== 'string' || !name.trim() || name.length > 128 || /[\0\r\n]/.test(name)) return false;
  if (platform === 'win32') return !WIN_VIRTUAL_ADAPTER.test(name);
  return DARWIN_OUTER_INTERFACE.test(name);
}

function listPhysicalInterfaces(deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'win32') {
    const all = (deps.networkInterfaces || os.networkInterfaces)();
    return Object.keys(all).filter(n => DARWIN_OUTER_INTERFACE.test(n) && all[n].some(usableIPv4)).sort();
  }
  const bin = deps.helper ?? helperBinary('win32');
  if (bin) {
    try {
      const out = (deps.execFileSync || cp.execFileSync)(bin, ['interfaces'], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const parsed = JSON.parse(out);
      if (Array.isArray(parsed?.interfaces)) {
        return parsed.interfaces.filter(x => x?.name && !x.virtual && !WIN_VIRTUAL_ADAPTER.test(x.name)).map(x => x.name).sort();
      }
    } catch {}
  }
  // No helper, or it failed: a name-based guess could offer a VPN adapter as
  // the physical interface. Offer nothing instead.
  return [];
}

function checkScopedRoute(interfaceName, targetIP, deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'win32') {
    const run = deps.route || (args => cp.execFileSync('/sbin/route', args, { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'pipe'] }));
    let output;
    try {
      output = run(['-n', 'get', '-ifscope', interfaceName, targetIP]);
    } catch {
      const err = Error('无法核验节点到物理网卡的限定路由；Claude 已停止联网');
      err.code = 'CC_ENGINE_ROUTE_UNAVAILABLE';
      throw err;
    }
    if (output.match(/interface:\s*(\S+)/)?.[1] !== interfaceName) {
      const err = Error('节点外层连接未指向选定物理网卡；Claude 已停止联网');
      err.code = 'CC_ENGINE_ROUTE_MISMATCH';
      throw err;
    }
    return { interfaceName, scopedRouteChecked: true, packetCaptureVerified: false };
  }
  const bin = deps.helper ?? helperBinary('win32');
  if (!bin) {
    const err = Error('缺少 Windows 路由核验组件 cccare-win-helper.exe；Claude 已停止联网');
    err.code = 'CC_ENGINE_ROUTE_UNAVAILABLE';
    throw err;
  }
  let parsed;
  try {
    const out = (deps.execFileSync || cp.execFileSync)(bin, ['route-check', interfaceName, targetIP], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    parsed = JSON.parse(out);
  } catch (e) {
    const msg = String(e?.stderr || e?.message || '');
    const err = Error(msg.includes('route mismatch')
      ? '节点外层连接未指向选定物理网卡；Claude 已停止联网'
      : '无法核验节点到物理网卡的限定路由；Claude 已停止联网');
    err.code = msg.includes('route mismatch') ? 'CC_ENGINE_ROUTE_MISMATCH' : 'CC_ENGINE_ROUTE_UNAVAILABLE';
    throw err;
  }
  if (!parsed?.ok || parsed.interfaceName !== interfaceName) {
    const err = Error('节点外层连接未指向选定物理网卡；Claude 已停止联网');
    err.code = 'CC_ENGINE_ROUTE_MISMATCH';
    throw err;
  }
  return { interfaceName, scopedRouteChecked: true, sourceIP: parsed.sourceIP, packetCaptureVerified: false };
}

function checkScopedRouteAsync(interfaceName, targetIP, deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'win32') {
    const execAsync = deps.route || (args => new Promise((resolve, reject) =>
      cp.execFile('/sbin/route', args, { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'pipe'] }, (err, stdout) => err ? reject(err) : resolve(stdout))
    ));
    return Promise.resolve().then(() => execAsync(['-n', 'get', '-ifscope', interfaceName, targetIP])).then(output => {
      if (output.match(/interface:\s*(\S+)/)?.[1] !== interfaceName) {
        const err = Error('节点外层连接未指向选定物理网卡；Claude 已停止联网');
        err.code = 'CC_ENGINE_ROUTE_MISMATCH';
        throw err;
      }
      return { interfaceName, scopedRouteChecked: true, packetCaptureVerified: false };
    }, e => {
      if (e?.code === 'CC_ENGINE_ROUTE_MISMATCH') throw e;
      const err = Error('无法核验节点到物理网卡的限定路由；Claude 已停止联网');
      err.code = 'CC_ENGINE_ROUTE_UNAVAILABLE';
      throw err;
    });
  }
  const bin = deps.helper ?? helperBinary('win32');
  if (!bin) {
    const err = Error('缺少 Windows 路由核验组件 cccare-win-helper.exe；Claude 已停止联网');
    err.code = 'CC_ENGINE_ROUTE_UNAVAILABLE';
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    cp.execFile(bin, ['route-check', interfaceName, targetIP], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message || '');
        const outErr = Error(msg.includes('route mismatch')
          ? '节点外层连接未指向选定物理网卡；Claude 已停止联网'
          : '无法核验节点到物理网卡的限定路由；Claude 已停止联网');
        outErr.code = msg.includes('route mismatch') ? 'CC_ENGINE_ROUTE_MISMATCH' : 'CC_ENGINE_ROUTE_UNAVAILABLE';
        return reject(outErr);
      }
      try {
        const parsed = JSON.parse(stdout);
        if (!parsed?.ok || parsed.interfaceName !== interfaceName) {
          const outErr = Error('节点外层连接未指向选定物理网卡；Claude 已停止联网');
          outErr.code = 'CC_ENGINE_ROUTE_MISMATCH';
          return reject(outErr);
        }
        resolve({ interfaceName, scopedRouteChecked: true, sourceIP: parsed.sourceIP, packetCaptureVerified: false });
      } catch {
        const outErr = Error('无法核验节点到物理网卡的限定路由；Claude 已停止联网');
        outErr.code = 'CC_ENGINE_ROUTE_UNAVAILABLE';
        reject(outErr);
      }
    });
  });
}

module.exports = {
  DARWIN_OUTER_INTERFACE,
  WIN_VIRTUAL_ADAPTER,
  usableIPv4,
  isValidOuterInterfaceName,
  listPhysicalInterfaces,
  checkScopedRoute,
  checkScopedRouteAsync
};
