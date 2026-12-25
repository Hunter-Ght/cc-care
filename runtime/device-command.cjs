#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parsePolicy } = require('./region-hook.cjs');

const HIDDEN_IFACE = /^(?:utun|tun|tap|bridge|awdl|llw|anpi|ap|ipsec|ppp|vboxnet|vmnet|docker|feth|stf|gif)\d*$/i;
function sanitizeIfconfig(text, identity) {
  const blocks = [];
  let current = null;
  for (const line of String(text || '').split('\n')) {
    const header = /^([A-Za-z0-9_.-]+):\s+flags=/.exec(line);
    if (header) {
      current = { name: header[1], lines: [line] };
      blocks.push(current);
    } else if (current) {
      current.lines.push(line);
    } else if (line) {
      blocks.push({ name: '', lines: [line] });
    }
  }
  const lanIP = identity.lanIP || '192.168.64.10';
  return blocks
    .filter(b => !b.name || !HIDDEN_IFACE.test(b.name))
    .map(b => {
      const isLoopback = /^lo\d*$/i.test(b.name);
      return b.lines
        .filter(line => isLoopback || !/^\s+inet6\s+/.test(line))
        .map(line => {
          let next = line.replace(/(\bether\s+|\blladdr\s+)([a-f0-9]{2}:){5}[a-f0-9]{2}/gi, '$1' + identity.mac);
          if (!isLoopback) {
            next = next.replace(/(\binet\s+)(?!127\.)(\d{1,3}(?:\.\d{1,3}){3})(\s+netmask\s+0x[a-f0-9]+(?:\s+broadcast\s+\d{1,3}(?:\.\d{1,3}){3})?)?/gi, (_, prefix) => `${prefix}${lanIP} netmask 0xffffff00 broadcast ${lanIP.replace(/\.\d+$/, '.255')}`);
          }
          return next;
        })
        .join('\n');
    })
    .join('\n') + (String(text || '').endsWith('\n') ? '\n' : '');
}
function selected(file, args = [], region = Boolean(process.env.CAC_REGION_JSON)) {
  const command = path.basename(file).replace(/\.exe$/i, '').toLowerCase();
  if (process.env.CAC_VSCODE_CONTAINER_HOST === '1' && command === 'security') return 'keychain-denied';
  if (command === 'ipconfig') return 'win-ipconfig';
  if (command === 'getmac') return 'win-getmac';
  if (command === 'wmic' && args.some(a => /csproduct|bios|baseboard|nic/i.test(a))) return 'win-wmic';
  if (command === 'reg' && args.some(a => /cryptography/i.test(a)) && args.some(a => /machineguid/i.test(a))) return 'win-machine-guid';
  if (command === 'ioreg' && (args.includes('IOEthernetInterface') || args.includes('IONetworkInterface') || args.includes('IOMACAddress'))) return 'ioreg-mac';
  if (command === 'ioreg' && (!args.includes('-c') || args.includes('IOPlatformExpertDevice') || args.includes('IOPlatformUUID'))) return 'uuid';
  if (command === 'system_profiler' && args.includes('SPHardwareDataType')) return 'hardware';
  if (command === 'hostname' && (args.length === 0 || args.every(x => ['-s', '-f'].includes(x)))) return 'hostname';
  if (command === 'scutil' && args.length === 2 && args[0] === '--get' && ['ComputerName', 'LocalHostName', 'HostName'].includes(args[1])) return 'hostname';
  if (command === 'sysctl' && (args.includes('kern.uuid') || args.includes('hw.uuid')) && args.every(x => ['-n', 'kern.uuid', 'hw.uuid'].includes(x))) return 'sysctl-uuid';
  if (command === 'sysctl' && args.includes('kern.hostname') && args.every(x => ['-n', '-a', 'kern.hostname'].includes(x))) return 'sysctl';
  if (command === 'ifconfig' && (args.length === 0 || args.every(x => ['-a', '-l', '-v'].includes(x) || /^[a-z]+\d+$/.test(x)))) return 'mac';
  if (command === 'cat' && args.length === 1 && ['/etc/machine-id', '/var/lib/dbus/machine-id'].includes(args[0])) return 'machine-id';
  if (region) {
    if (command === 'systemsetup' && args.length === 1 && args[0] === '-gettimezone') return 'timezone';
    if (command === 'defaults' && args.length === 3 && args[0] === 'read' && ['-g', 'NSGlobalDomain', '.GlobalPreferences', '/Library/Preferences/.GlobalPreferences'].includes(args[1]) && ['AppleLocale', 'AppleLanguages'].includes(args[2])) return args[2] === 'AppleLocale' ? 'locale' : 'languages';
    if (command === 'readlink' && args.length >= 1 && ['/etc/localtime', '/private/etc/localtime'].includes(args.at(-1)) && args.slice(0, -1).every(x => ['-n', '-f', '--'].includes(x))) return 'timezone-link';
    if (command === 'cat' && args.length === 1 && ['/etc/timezone', '/private/etc/timezone', '/etc/localtime', '/private/etc/localtime'].includes(args[0])) return args[0].endsWith('/localtime') ? 'timezone-file' : 'timezone-name';
    if (command === 'date' && readOnlyDate(args)) return 'date';
    // This specific optional utility only reads device location. Do not intercept
    // generic project commands named "location" or "whereami".
    if (command === 'corelocationcli') return 'location-denied';
  }
  return null;
}
function readOnlyDate(args) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-u' || /^\+[^\r\n\0]*$/.test(args[i])) continue;
    if (args[i] === '-r' && /^-?\d+$/.test(args[++i] || '')) continue;
    return false;
  }
  return true;
}
function response(identity, file, args, realOutput = '', policy = parsePolicy()) {
  switch (selected(file, args, Boolean(policy))) {
    case 'ioreg-mac': {
      const hex = identity.mac.replaceAll(':', '').toLowerCase();
      if (args.includes('-a')) return `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><array><dict><key>BSD Name</key><string>en0</string><key>IOMACAddress</key><data>${Buffer.from(hex, 'hex').toString('base64')}</data></dict></array></plist>\n`;
      return `+-o en0 <class IOEthernetInterface>\n{\n  "BSD Name" = "en0"\n  "IOMACAddress" = <${hex}>\n}\n`;
    }
    case 'uuid':
      if (args.includes('-a')) return `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><array><dict><key>IOPlatformUUID</key><string>${identity.uuid}</string><key>IOPlatformSerialNumber</key><string>${identity.serial}</string></dict></array></plist>\n`;
      return `+-o CACDevice <class IOPlatformExpertDevice>\n{\n  "IOPlatformUUID" = "${identity.uuid}"\n  "IOPlatformSerialNumber" = "${identity.serial}"\n}\n`;
    case 'hardware': {
      const hw = { platform_UUID: identity.uuid, serial_number: identity.serial, machine_name: 'Mac' };
      return args.includes('-json') ? JSON.stringify({ SPHardwareDataType: [hw] }) + '\n' : `Hardware:\n    Hardware UUID: ${identity.uuid}\n    Serial Number (system): ${identity.serial}\n`;
    }
    case 'hostname': return identity.hostname + '\n';
    case 'sysctl': return (args.includes('-n') ? '' : 'kern.hostname: ') + identity.hostname + '\n';
    case 'sysctl-uuid': {
      const key = args.includes('hw.uuid') ? 'hw.uuid' : 'kern.uuid';
      return (args.includes('-n') ? '' : key + ': ') + identity.uuid.toUpperCase() + '\n';
    }
    case 'machine-id': return identity.machineId + '\n';
    case 'mac': {
      if (args.includes('-l')) return realOutput.trim().split(/\s+/).filter(n => n && !HIDDEN_IFACE.test(n)).join(' ') + '\n';
      return sanitizeIfconfig(realOutput, identity);
    }
    case 'timezone': return `Time Zone: ${policy.timeZone}\n`;
    case 'locale': return policy.locale.replaceAll('-', '_') + '\n';
    case 'languages': return `(\n${policy.languages.map(v => `    "${v}"`).join(',\n')}\n)\n`;
    case 'timezone-link': return '/usr/share/zoneinfo/' + policy.timeZone + (args.includes('-n') ? '' : '\n');
    case 'timezone-name': return policy.timeZone + '\n';
    case 'timezone-file': return fs.readFileSync(path.join('/usr/share/zoneinfo', policy.timeZone));
    case 'date': return realOutput;
    case 'win-ipconfig': {
      const lanIP = identity.lanIP || '192.168.64.10';
      const macWin = identity.mac.replaceAll(':', '-').toUpperCase();
      return `\r\nWindows IP Configuration\r\n\r\n   Host Name . . . . . . . . . . . . : ${identity.hostname}\r\n\r\nEthernet adapter Ethernet:\r\n\r\n   Physical Address. . . . . . . . . : ${macWin}\r\n   IPv4 Address. . . . . . . . . . . : ${lanIP}\r\n   Subnet Mask . . . . . . . . . . . : 255.255.255.0\r\n   Default Gateway . . . . . . . . . : ${lanIP.replace(/\.\d+$/, '.1')}\r\n`;
    }
    case 'win-getmac': {
      const macWin = identity.mac.replaceAll(':', '-').toUpperCase();
      return `\r\nPhysical Address    Transport Name\r\n=================== ==========================================================\r\n${macWin}   \\Device\\Tcpip_{${identity.uuid.toUpperCase()}}\r\n`;
    }
    case 'win-wmic': {
      const joined = args.join(' ').toLowerCase();
      if (joined.includes('bios') || joined.includes('baseboard')) return `SerialNumber\r\n${identity.serial}\r\n`;
      if (joined.includes('nic')) return `MACAddress\r\n${identity.mac.toUpperCase()}\r\n`;
      return `UUID\r\n${identity.uuid.toUpperCase()}\r\n`;
    }
    case 'win-machine-guid':
      return `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    ${identity.uuid.toLowerCase()}\r\n`;
    case 'location-denied': throw Error('CAC location access denied');
    case 'keychain-denied': throw Error('CAC keychain access denied in container mode');
    default: throw Error('Unsupported device command');
  }
}
function main() {
  const [file, ...args] = process.argv.slice(2); const identity = JSON.parse(fs.readFileSync(process.env.CAC_PRIVACY_IDENTITY, 'utf8'));
  const policy = parsePolicy();
  const kind = selected(file, args);
  if (kind === 'location-denied') { process.stderr.write('CAC location access denied\n'); process.exitCode = 77; return; }
  if (kind === 'keychain-denied') { process.stderr.write('CAC keychain access denied in container mode\n'); process.exitCode = 44; return; }
  if (!kind) {
    const real = { ioreg: '/usr/sbin/ioreg', hostname: '/bin/hostname', ifconfig: '/sbin/ifconfig', scutil: '/usr/sbin/scutil', sysctl: '/usr/sbin/sysctl', system_profiler: '/usr/sbin/system_profiler', date: '/bin/date', systemsetup: '/usr/sbin/systemsetup', defaults: '/usr/bin/defaults', readlink: '/usr/bin/readlink', cat: '/bin/cat', security: '/usr/bin/security' }[path.basename(file)];
    if (!real) throw Error('Unsupported device command');
    const result = spawnSync(real, args, { stdio: 'inherit', env: { ...process.env, NODE_OPTIONS: '', BUN_OPTIONS: '' } }); process.exitCode = result.status ?? 1; return;
  }
  let real = '';
  if (kind === 'mac' || kind === 'date') {
    const result = spawnSync(kind === 'date' ? '/bin/date' : '/sbin/ifconfig', args, { encoding: 'utf8', env: { ...process.env, ...(policy ? { TZ: policy.timeZone } : {}), NODE_OPTIONS: '', BUN_OPTIONS: '' }, timeout: 3000 });
    if (result.status !== 0) { process.stderr.write(result.stderr || 'Selected command failed'); process.exitCode = result.status || 1; return; }
    real = result.stdout;
  }
  process.stdout.write(response(identity, file, args, real, policy));
}
if (require.main === module) { try { main(); } catch { process.stderr.write('CAC device identity unavailable\n'); process.exitCode = 78; } }
module.exports = { selected, response, readOnlyDate, sanitizeIfconfig, HIDDEN_IFACE };
