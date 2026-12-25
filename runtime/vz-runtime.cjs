'use strict';
// CC Care built-in headless Apple Virtualization Linux VM runtime (Phase 3 / P3-1).
// Runs a single shared air-gapped Debian 13 arm64 VM via native Swift VZHelper
// (Virtualization.framework, zero GPL). Normal runtime boots attach zero network
// interfaces; Docker API and explicitly allow-listed host ports (Guard / IDE /
// Host Bridge) travel exclusively over Virtio vsock.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const https = require('node:https');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');
const posix = require('./platform/posix.cjs');

const DEBIAN_RELEASE = '20260712-2537';
const DEBIAN_IMAGE = Object.freeze({
  release: DEBIAN_RELEASE,
  tarXzName: `debian-13-genericcloud-arm64-${DEBIAN_RELEASE}.tar.xz`,
  tarXzSha512: '716e7542fb0298554f4d3368175e61ad224d82a7bf7ed16959fd55be76e250f37b7c81317a6973cefc324c98a93101eaf2c7d39211a4dd0b7480eccbdda0a694',
  rawName: `debian-13-genericcloud-arm64-${DEBIAN_RELEASE}.raw`,
  rawSha512: 'db7c97d96c0b0f897087e83cb8cca356e27c97492472b3a6777e2793c33bb6877e9294e0262dd480660b49fb7e59bc7146dbfc250236e7ef0caaab42acaedb6b',
  maxTarBytes: 600 * 1024 * 1024,
  maxRawBytes: 4 * 1024 * 1024 * 1024,
  mirrors: Object.freeze([
    { name: 'nju', url: `https://mirrors.nju.edu.cn/debian-cdimage/cloud/trixie/${DEBIAN_RELEASE}/debian-13-genericcloud-arm64-${DEBIAN_RELEASE}.tar.xz` },
    { name: 'official', url: `https://cloud.debian.org/images/cloud/trixie/${DEBIAN_RELEASE}/debian-13-genericcloud-arm64-${DEBIAN_RELEASE}.tar.xz` }
  ])
});

const DEFAULT_SETTINGS = Object.freeze({
  schema: 1,
  memoryGiB: 2,
  cpus: 4,
  diskGiB: 16,
  idleTimeoutSeconds: 600
});

const SLOT_COUNT = 16;

// Guest vsock agent embedded into cloud-init user-data during one-time bootstrap.
// Listens on AF_VSOCK port 2376 for host control commands, dynamically opens TCP
// listeners bound ONLY to 172.17.0.1 (docker0 gateway, unreachable from --internal
// workload networks), and mounts/unmounts independent per-slot VirtioFS devices
// under /mnt/cccare-slots/s<N> so concurrent containers never invalidate each other.
const GUEST_AGENT_PY = String.raw`#!/usr/bin/env python3
import json
import os
import select
import socket
import subprocess
import threading

BRIDGE_IP = '172.17.0.1'
HOST_CID = 2
CTRL_PORT = 2376
SLOTS_ROOT = '/mnt/cccare-slots'
MAX_SLOTS = 32
CMD_ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin'}

lock = threading.Lock()
slot_lock = threading.Lock()
listeners = {}


def relay(a, b):
    try:
        while True:
            r, _, _ = select.select([a, b], [], [], 60.0)
            if not r:
                continue
            for src in r:
                dst = b if src is a else a
                data = src.recv(65536)
                if not data:
                    return
                dst.sendall(data)
    except OSError:
        pass
    finally:
        for s in (a, b):
            try:
                s.close()
            except OSError:
                pass


def accept_loop(port, srv, stop_evt):
    while not stop_evt.is_set():
        try:
            r, _, _ = select.select([srv], [], [], 1.0)
            if not r:
                continue
            cli, _ = srv.accept()
        except OSError:
            break
        def handle(c=cli):
            vs = None
            try:
                vs = socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM)
                vs.connect((HOST_CID, port))
                relay(c, vs)
            except OSError:
                for s in (c, vs):
                    if s is not None:
                        try:
                            s.close()
                        except OSError:
                            pass
        threading.Thread(target=handle, daemon=True).start()
    try:
        srv.close()
    except OSError:
        pass


def open_port(port):
    if not isinstance(port, int) or port < 1024 or port > 65535:
        return {'ok': False, 'error': 'invalid port'}
    with lock:
        if port in listeners:
            return {'ok': True, 'port': port}
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind((BRIDGE_IP, port))
        srv.listen(128)
        stop_evt = threading.Event()
        t = threading.Thread(target=accept_loop, args=(port, srv, stop_evt), daemon=True)
        listeners[port] = (srv, stop_evt, t)
        t.start()
    return {'ok': True, 'port': port}


def close_port(port):
    with lock:
        entry = listeners.pop(port, None)
    if entry:
        srv, stop_evt, _ = entry
        stop_evt.set()
        try:
            srv.close()
        except OSError:
            pass
    return {'ok': True}


def mount_slot(slot):
    if not isinstance(slot, int) or isinstance(slot, bool) or slot < 0 or slot >= MAX_SLOTS:
        return {'ok': False, 'error': 'invalid slot'}
    mp = f'{SLOTS_ROOT}/s{slot}'
    tag = f'slot-{slot}'
    with slot_lock:
        os.makedirs(mp, mode=0o755, exist_ok=True)
        if os.path.ismount(mp):
            return {'ok': True, 'slot': slot, 'mountpoint': mp, 'alreadyMounted': True}
        res = subprocess.run(['mount', '-t', 'virtiofs', tag, mp], capture_output=True, text=True, timeout=15, env=CMD_ENV)
        if res.returncode != 0:
            return {'ok': False, 'error': (res.stderr or res.stdout or f'mount exit {res.returncode}').strip()}
    return {'ok': True, 'slot': slot, 'mountpoint': mp}


def umount_slot(slot):
    if not isinstance(slot, int) or isinstance(slot, bool) or slot < 0 or slot >= MAX_SLOTS:
        return {'ok': False, 'error': 'invalid slot'}
    mp = f'{SLOTS_ROOT}/s{slot}'
    with slot_lock:
        if not os.path.ismount(mp):
            return {'ok': True, 'slot': slot, 'alreadyUnmounted': True}
        res = subprocess.run(['umount', mp], capture_output=True, text=True, timeout=15, env=CMD_ENV)
        if res.returncode != 0:
            err = (res.stderr or res.stdout or f'umount exit {res.returncode}').strip()
            return {'ok': False, 'busy': 'busy' in err.lower(), 'error': err}
    return {'ok': True, 'slot': slot}


def handle_ctrl(conn):
    try:
        buf = b''
        while len(buf) < 65536:
            chunk = conn.recv(4096)
            if not chunk:
                break
            buf += chunk
            if b'\n' in buf:
                break
        req = json.loads(buf.decode('utf-8').strip())
        op = req.get('op')
        if op == 'ping':
            docker_ok = os.path.exists('/run/docker.sock')
            resp = {
                'ok': True,
                'uname': os.uname().release,
                'dockerReady': docker_ok,
                'slotMountSupported': True,
                'staticReady': os.path.ismount('/mnt/cccare-static')
            }
        elif op == 'open':
            resp = open_port(req.get('port'))
        elif op == 'close':
            resp = close_port(req.get('port'))
        elif op == 'mount_slot':
            resp = mount_slot(req.get('slot'))
        elif op == 'umount_slot':
            resp = umount_slot(req.get('slot'))
        elif op == 'list':
            with lock:
                resp = {'ok': True, 'ports': sorted(listeners.keys())}
        else:
            resp = {'ok': False, 'error': f'unknown op: {op}'}
    except Exception as exc:
        resp = {'ok': False, 'error': str(exc)}
    try:
        conn.sendall((json.dumps(resp) + '\n').encode('utf-8'))
    except OSError:
        pass
    finally:
        try:
            conn.close()
        except OSError:
            pass


def main():
    srv = socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM)
    srv.bind((socket.VMADDR_CID_ANY, CTRL_PORT))
    srv.listen(32)
    while True:
        conn, _ = srv.accept()
        threading.Thread(target=handle_ctrl, args=(conn,), daemon=True).start()


if __name__ == '__main__':
    main()
`;

const vzDir = () => path.join(cfg.home(), 'vz');
const baseImageDir = () => path.join(vzDir(), 'base-images');
const baseTarPath = () => path.join(baseImageDir(), DEBIAN_IMAGE.tarXzName);
const baseRawCachePath = () => path.join(baseImageDir(), DEBIAN_IMAGE.rawName);
const baseReceiptPath = () => path.join(baseImageDir(), 'receipt.json');
const diskPath = () => path.join(vzDir(), 'disk.raw');
const prevDiskPath = () => path.join(vzDir(), 'disk.prev.raw');
const efiStorePath = () => path.join(vzDir(), 'efi-vars.fd');
const prevEfiStorePath = () => path.join(vzDir(), 'efi-vars.prev.fd');
const machineIdPath = () => path.join(vzDir(), 'machine-id.bin');
const seedIsoPath = () => path.join(vzDir(), 'cidata.iso');
const consoleLogPath = () => path.join(vzDir(), 'console.log');
const configPath = () => path.join(vzDir(), 'config.json');
const vmReceiptPath = () => path.join(vzDir(), 'vm.json');
const prevVmReceiptPath = () => path.join(vzDir(), 'vm.prev.json');
const liveImageReceiptPath = () => path.join(cfg.home(), 'strict-images', 'embedded-vz.json');
const prevImageReceiptPath = () => path.join(vzDir(), 'image-receipt.prev.json');
const settingsPath = () => path.join(vzDir(), 'settings.json');
const pidPath = () => path.join(vzDir(), 'vz.pid');
const sharesStatePath = () => path.join(vzDir(), 'shares-state.json');
const sharesLockPath = () => path.join(vzDir(), 'shares.lock');
const sessionFilesRoot = () => path.join(vzDir(), 'session-files');
const prepareLockPath = () => path.join(vzDir(), 'prepare.lock');
const startLockPath = () => path.join(vzDir(), 'start.lock');

// Keep Unix domain socket paths strictly below macOS UNIX_PATH_MAX (104 bytes).
function socketPaths() {
  const dir = vzDir();
  const directControl = path.join(dir, 'control.sock');
  const directDocker = path.join(dir, 'docker.sock');
  if (Buffer.byteLength(directControl) <= 96 && Buffer.byteLength(directDocker) <= 96) {
    return { dir, controlSocketPath: directControl, dockerSocketPath: directDocker };
  }
  const tag = crypto.createHash('sha256').update(dir).digest('hex').slice(0, 12);
  const shortDir = path.join(os.tmpdir(), `cccare-vz-${tag}`);
  return {
    dir: shortDir,
    controlSocketPath: path.join(shortDir, 'c.sock'),
    dockerSocketPath: path.join(shortDir, 'd.sock')
  };
}

function privateJSON(file) {
  io.safe(file);
  const s = fs.lstatSync(file);
  if (!s.isFile() || (posix.mode(s) & 0o077) || s.size > 1024 * 1024) {
    throw Error('内置虚拟机记录权限或格式异常');
  }
  return cfg.readJSON(file);
}

function bootstrapRecipeHash() {
  const h = crypto.createHash('sha256');
  h.update('vz-bootstrap:v2\n');
  h.update(DEBIAN_IMAGE.release + '\n' + DEBIAN_IMAGE.tarXzSha512 + '\n' + DEBIAN_IMAGE.rawSha512 + '\n');
  h.update(GUEST_AGENT_PY);
  for (const f of ['Dockerfile', 'start.sh']) {
    const p = path.join(__dirname, 'strict', f);
    if (fs.existsSync(p)) {
      h.update(f + '\0');
      h.update(fs.readFileSync(p));
    }
  }
  return h.digest('hex');
}

function readSettings() {
  const file = settingsPath();
  if (!fs.existsSync(file)) return { ...DEFAULT_SETTINGS };
  try {
    const raw = privateJSON(file);
    return normalizeSettings(raw);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function normalizeSettings(raw = {}) {
  const hostGiB = Math.max(2, Math.floor(os.totalmem() / (1024 ** 3)));
  const maxMemGiB = Math.min(8, Math.max(2, hostGiB - 2));
  const maxCpu = Math.max(1, Math.min(8, os.cpus().length || 4));
  const mem = Number.isInteger(raw.memoryGiB) ? Math.max(1, Math.min(maxMemGiB, raw.memoryGiB)) : Math.min(DEFAULT_SETTINGS.memoryGiB, maxMemGiB);
  const cpus = Number.isInteger(raw.cpus) ? Math.max(1, Math.min(maxCpu, raw.cpus)) : Math.min(DEFAULT_SETTINGS.cpus, maxCpu);
  const disk = Number.isInteger(raw.diskGiB) ? Math.max(8, Math.min(64, raw.diskGiB)) : DEFAULT_SETTINGS.diskGiB;
  const idle = Number.isInteger(raw.idleTimeoutSeconds)
    ? (raw.idleTimeoutSeconds === 0 ? 0 : Math.max(60, Math.min(7200, raw.idleTimeoutSeconds)))
    : DEFAULT_SETTINGS.idleTimeoutSeconds;
  return { schema: 1, memoryGiB: mem, cpus, diskGiB: disk, idleTimeoutSeconds: idle };
}

function writeSettings(patch = {}) {
  const next = normalizeSettings({ ...readSettings(), ...patch });
  io.mkdir(vzDir());
  io.write(settingsPath(), next);
  return next;
}

function helperBinary(deps = {}) {
  const candidates = [
    deps.helperBinary,
    process.env.CAC_VZ_HELPER,
    // Packaged CC Care.app: Contents/Resources/node -> Contents/Resources/VZHelper
    path.join(path.dirname(process.execPath), 'VZHelper'),
    // Repo dev build
    path.join(__dirname, '..', '.build', 'VZHelper'),
    path.join(__dirname, '..', 'dist', 'CC Care.app', 'Contents', 'Resources', 'VZHelper')
  ].filter(Boolean);

  for (const p of candidates) {
    try {
      const st = fs.lstatSync(p);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      if ((posix.mode(st) & 0o022) !== 0) continue; // refuse group/world-writable helper
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {}
  }
  return null;
}

function checkSupport(deps = {}) {
  if ((deps.platform || process.platform) !== 'darwin') {
    return { supported: false, available: false, reason: '内置 Apple 虚拟机仅支持 macOS（Apple Silicon）。' };
  }
  if ((deps.arch || process.arch) !== 'arm64') {
    return { supported: false, available: false, reason: '内置 Apple 虚拟机仅支持 Apple Silicon（arm64）Mac。' };
  }
  const bin = helperBinary(deps);
  if (!bin) {
    return { supported: true, available: false, reason: '未找到内置虚拟机启动组件（VZHelper）。' };
  }
  try {
    const out = (deps.execFileSync || cp.execFileSync)(bin, ['check'], { encoding: 'utf8', timeout: 5000 });
    const parsed = JSON.parse(out.trim());
    if (parsed && parsed.available === true) {
      return {
        supported: true,
        available: true,
        helperBinary: bin,
        minCPU: parsed.minCPU,
        maxCPU: parsed.maxCPU,
        minMemory: parsed.minMemory,
        maxMemory: parsed.maxMemory,
        reason: ''
      };
    }
  } catch (e) {
    return { supported: true, available: false, helperBinary: bin, reason: '虚拟化组件检查失败：' + (e.stderr || e.message || '未知错误').toString().trim() };
  }
  return { supported: true, available: false, helperBinary: bin, reason: '当前系统未启用 Apple Virtualization 权限。' };
}

function readVmReceipt() {
  const file = vmReceiptPath();
  if (!fs.existsSync(file)) return null;
  try {
    const r = privateJSON(file);
    if (r.schema !== 1 || r.imageRelease !== DEBIAN_IMAGE.release || !/^[a-f0-9]{64}$/.test(r.recipeHash || '')) return null;
    if (!fs.existsSync(diskPath())) return null;
    return r;
  } catch {
    return null;
  }
}

function baseImageReady() {
  const receipt = baseReceiptPath();
  if (!fs.existsSync(receipt)) return { ready: false, format: null, path: null };
  try {
    const r = privateJSON(receipt);
    if (r.schema !== 1 || r.release !== DEBIAN_IMAGE.release) return { ready: false, format: null, path: null };
    if (r.format === 'tar.xz' && r.sha512 === DEBIAN_IMAGE.tarXzSha512 && fs.existsSync(baseTarPath())) {
      return { ready: true, format: 'tar.xz', path: baseTarPath() };
    }
    if (r.format === 'raw' && r.sha512 === DEBIAN_IMAGE.rawSha512 && fs.existsSync(baseRawCachePath())) {
      return { ready: true, format: 'raw', path: baseRawCachePath() };
    }
  } catch {}
  return { ready: false, format: null, path: null };
}

function controlRequestSync(payload, deps = {}) {
  const { controlSocketPath } = deps.socketPaths || socketPaths();
  if (!fs.existsSync(controlSocketPath)) {
    throw Error('内置虚拟机尚未运行');
  }
  // Synchronous helper using a tiny child Node snippet ONLY when caller is sync;
  // prefer async controlRequest() whenever possible.
  const script = `
const net=require('node:net');
const s=net.connect(${JSON.stringify(controlSocketPath)});
let buf='';
s.setTimeout(5000,()=>{s.destroy(Error('timeout'));});
s.on('connect',()=>{s.write(${JSON.stringify(JSON.stringify(payload) + '\n')});});
s.on('data',c=>{buf+=c.toString('utf8');if(buf.includes('\\n')){s.end();}});
s.on('end',()=>{process.stdout.write(buf.trim());});
s.on('error',e=>{process.stderr.write(e.message);process.exit(1);});
`;
  const out = (deps.execFileSync || cp.execFileSync)(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 8000 });
  return JSON.parse(out.trim());
}

function controlRequest(payload, deps = {}) {
  const { controlSocketPath } = deps.socketPaths || socketPaths();
  const timeoutMs = deps.timeoutMs || 10000;
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(controlSocketPath)) {
      return reject(Error('内置虚拟机尚未运行'));
    }
    const sock = net.connect(controlSocketPath);
    let buf = '';
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      err ? reject(err) : resolve(val);
    };
    const timer = setTimeout(() => done(Error('内置虚拟机控制通道超时')), timeoutMs);
    sock.on('connect', () => {
      sock.write(JSON.stringify(payload) + '\n');
    });
    sock.on('data', chunk => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        try {
          done(null, JSON.parse(buf.slice(0, nl)));
        } catch {
          done(Error('内置虚拟机控制响应格式无效'));
        }
      }
    });
    sock.on('error', err => done(err));
    sock.on('close', () => {
      if (!settled) done(Error('内置虚拟机控制连接提前关闭'));
    });
  });
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function runningPid(customPidFile = pidPath()) {
  const f = customPidFile || pidPath();
  if (!fs.existsSync(f)) return null;
  try {
    const pid = Number.parseInt(fs.readFileSync(f, 'utf8').trim(), 10);
    return isPidAlive(pid) ? pid : null;
  } catch {
    return null;
  }
}

function status(deps = {}) {
  const sup = checkSupport(deps);
  const receipt = readVmReceipt();
  const base = baseImageReady();
  const pid = runningPid();
  const { controlSocketPath, dockerSocketPath } = deps.socketPaths || socketPaths();
  const running = Boolean(pid && fs.existsSync(controlSocketPath) && fs.existsSync(dockerSocketPath));
  const settings = readSettings();
  const prepared = Boolean(receipt && receipt.recipeHash === bootstrapRecipeHash());
  let live = null;
  if (running && deps.probeLive !== false) {
    try {
      live = controlRequestSync({ op: 'status' }, { ...deps, socketPaths: { controlSocketPath, dockerSocketPath } });
    } catch {}
  }
  return {
    supported: sup.supported,
    available: sup.available,
    reason: sup.reason || '',
    prepared,
    needsRebuild: Boolean(receipt && !prepared),
    hasPreviousBackup: fs.existsSync(prevDiskPath()),
    baseImageReady: base.ready,
    baseImageFormat: base.format,
    imageRelease: DEBIAN_IMAGE.release,
    running: Boolean(running && (!live || live.ok !== false)),
    pid: running ? pid : null,
    dockerSocketPath: running ? dockerSocketPath : null,
    controlSocketPath: running ? controlSocketPath : null,
    uname: receipt?.uname || null,
    settings,
    live
  };
}

function hashFileSha512(filePath, maxBytes, { insideCac = true } = {}) {
  let fd;
  try {
    if (insideCac) io.safe(filePath);
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size <= 0 || st.size > maxBytes) {
      throw Error('镜像文件类型或大小异常');
    }
    const h = crypto.createHash('sha512');
    const buf = Buffer.alloc(1024 * 1024);
    let offset = 0;
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, offset)) > 0) {
      h.update(buf.subarray(0, n));
      offset += n;
      if (offset > maxBytes) throw Error('镜像文件超过大小限制');
    }
    return { sha512: h.digest('hex'), size: offset };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function httpsGetStream(url, signal, headers, redirectsLeft = 5) {
  const trust = require('./tls-trust.cjs');
  const verification = trust.options({}, { scope: 'download', message: '无法读取下载 Debian 镜像所需的系统信任证书；没有跳过 HTTPS 校验' });
  const target = new URL(url);
  if (target.protocol !== 'https:') {
    return Promise.reject(Error('拒绝非 HTTPS 镜像下载地址'));
  }
  return new Promise((resolve, reject) => {
    const req = https.get(target.toString(), { ...verification, signal, agent: false, timeout: 30000, headers: { 'User-Agent': 'CC-Care', ...headers } }, res => {
      const code = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location && redirectsLeft > 0) {
        const nextUrl = new URL(res.headers.location, target).toString();
        res.resume();
        httpsGetStream(nextUrl, signal, headers, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      resolve(res);
    });
    req.setTimeout(30000, () => req.destroy(Error('镜像下载连接超时')));
    req.once('error', err => reject(trust.failure(err, 'download', target.hostname)));
  });
}

function emitEvent(deps, event) {
  if (deps.onProgress) deps.onProgress(event);
  else process.stderr.write('CC_CARE_VZ_EVENT ' + JSON.stringify(event) + '\n');
}

function partialImageSize(file) {
  io.safe(file);
  let st;
  try { st = fs.lstatSync(file); }
  catch (err) {
    if (err.code === 'ENOENT') return 0;
    throw err;
  }
  if (!st.isFile() || (posix.mode(st) & 0o077) || st.size > DEBIAN_IMAGE.maxTarBytes) {
    throw Error('未完成的镜像文件权限、类型或大小异常');
  }
  return st.size;
}

async function saveImageResponse(res, file, offset, mirror, deps) {
  try {
    if (res.statusCode !== 200 && res.statusCode !== 206) throw Error(`HTTP ${res.statusCode}`);
    if (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity') {
      throw Error('镜像响应使用了非预期的传输编码');
    }
    const lengthHeader = res.headers['content-length'];
    const length = lengthHeader === undefined ? null : Number(lengthHeader);
    if (length !== null && (!/^\d+$/.test(lengthHeader) || !Number.isSafeInteger(length) || length < 1)) {
      throw Error('镜像响应长度无效');
    }
    let received = 0;
    let total = length;
    let responseEnd = length;
    if (res.statusCode === 206) {
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers['content-range'] || '');
      const [start, end, size] = match ? match.slice(1).map(Number) : [];
      if (!offset || start !== offset || !Number.isSafeInteger(end) || !Number.isSafeInteger(size)
        || end < start || end >= size || (length !== null && length !== end - start + 1)) {
        throw Error('镜像断点响应与已下载范围不一致');
      }
      received = offset;
      total = size;
      responseEnd = end + 1;
    }
    const maxBytes = DEBIAN_IMAGE.maxTarBytes;
    if (total > maxBytes) throw Error('镜像大小超出上限');
    if (partialImageSize(file) !== offset) throw Error('未完成的镜像文件已改变，请重试');
    const out = fs.createWriteStream(file, {
      mode: 0o600,
      flags: fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW
        | (received ? fs.constants.O_APPEND : fs.constants.O_TRUNC)
    });
    const report = () => emitEvent(deps, { stage: 'download', mirror, received, total: total || 0 });
    let lastEmit = 0;
    const count = new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        if (received > maxBytes || (responseEnd !== null && received > responseEnd)) {
          return callback(Error('镜像响应超出声明的范围或大小上限'));
        }
        if (Date.now() - lastEmit >= 250) {
          lastEmit = Date.now();
          report();
        }
        callback(null, chunk);
      }
    });
    await pipeline(res, count, out, { signal: deps.signal });
    if (total !== null && received !== total) throw Error('镜像尚未下载完整，可继续重试');
    return received;
  } finally {
    res.destroy();
  }
}

async function downloadBaseImage(deps = {}) {
  const existing = baseImageReady();
  if (existing.ready) {
    // Re-verify cached digest before trusting it
    const maxB = existing.format === 'tar.xz' ? DEBIAN_IMAGE.maxTarBytes : DEBIAN_IMAGE.maxRawBytes;
    const expected = existing.format === 'tar.xz' ? DEBIAN_IMAGE.tarXzSha512 : DEBIAN_IMAGE.rawSha512;
    try {
      if (hashFileSha512(existing.path, maxB).sha512 === expected) {
        return existing;
      }
    } catch {}
  }

  io.mkdir(baseImageDir());
  const mirrors = deps.mirrors || DEBIAN_IMAGE.mirrors;
  const errors = [];
  const partial = baseTarPath() + '.part';

  for (const mirror of mirrors) {
    try {
      const request = deps.request || httpsGetStream;
      const offset = partialImageSize(partial);
      emitEvent(deps, { stage: 'download', mirror: mirror.name, received: offset, total: 0 });
      deps.signal?.throwIfAborted();
      const headers = { 'Accept-Encoding': 'identity', ...(offset ? { Range: `bytes=${offset}-` } : {}) };
      const res = await request(mirror.url, deps.signal, headers);
      // 416 can also mean the complete file was saved just before the connection failed.
      let received;
      if (offset && res.statusCode === 416) {
        const alreadyComplete = res.headers['content-range'] === `bytes */${offset}`;
        res.destroy();
        if (alreadyComplete && hashFileSha512(partial, DEBIAN_IMAGE.maxTarBytes).sha512 === DEBIAN_IMAGE.tarXzSha512) {
          received = offset;
        } else {
          const full = await request(mirror.url, deps.signal, { 'Accept-Encoding': 'identity' });
          if (full.statusCode !== 200) {
            full.destroy();
            throw Error(`HTTP ${full.statusCode}（重新请求完整镜像）`);
          }
          received = await saveImageResponse(full, partial, offset, mirror.name, deps);
        }
      } else {
        received = await saveImageResponse(res, partial, offset, mirror.name, deps);
      }
      if (!received || hashFileSha512(partial, DEBIAN_IMAGE.maxTarBytes).sha512 !== DEBIAN_IMAGE.tarXzSha512) {
        fs.unlinkSync(partial);
        throw Error('SHA-512 校验不匹配，已丢弃未通过校验的文件');
      }
      fs.renameSync(partial, baseTarPath());
      fs.chmodSync(baseTarPath(), 0o600);
      io.write(baseReceiptPath(), {
        schema: 1,
        release: DEBIAN_IMAGE.release,
        format: 'tar.xz',
        sha512: DEBIAN_IMAGE.tarXzSha512,
        source: mirror.name,
        at: new Date().toISOString()
      });
      emitEvent(deps, { stage: 'download', mirror: mirror.name, received, total: received });
      return { ready: true, format: 'tar.xz', path: baseTarPath() };
    } catch (err) {
      errors.push(`${mirror.name}: ${err.message}`);
      if (deps.signal?.aborted) break;
    }
  }
  throw Error(`无法下载 Debian 13 系统镜像（${errors.join('；')}）。可改用本地文件导入。`);
}

function importBaseImage(filePath, deps = {}) {
  if (!filePath || typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    throw Error('请选择有效的本地镜像文件');
  }
  const st = fs.lstatSync(filePath);
  if (!st.isFile() || st.isSymbolicLink()) {
    throw Error('拒绝导入符号链接或非普通文件');
  }
  const { sha512 } = hashFileSha512(filePath, DEBIAN_IMAGE.maxRawBytes, { insideCac: false });
  let format = null;
  let dest = null;
  if (sha512 === DEBIAN_IMAGE.tarXzSha512) {
    format = 'tar.xz';
    dest = baseTarPath();
  } else if (sha512 === DEBIAN_IMAGE.rawSha512) {
    format = 'raw';
    dest = baseRawCachePath();
  } else {
    throw Error(`该文件 SHA-512 与内置固定的 Debian 13 (${DEBIAN_IMAGE.release}) arm64 镜像不一致，未写入任何文件。`);
  }
  io.mkdir(baseImageDir());
  const tmp = path.join(baseImageDir(), `.import-${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.copyFileSync(filePath, tmp);
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, dest);
    io.write(baseReceiptPath(), {
      schema: 1,
      release: DEBIAN_IMAGE.release,
      format,
      sha512,
      source: 'local-import',
      at: new Date().toISOString()
    });
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
  return { imported: true, format, release: DEBIAN_IMAGE.release, sha512 };
}

function buildCloudInitFiles(outDir, opts = {}) {
  const aptMirror = opts.aptMirror || '';
  const agentB64 = Buffer.from(GUEST_AGENT_PY, 'utf8').toString('base64');
  const metaData = [
    `instance-id: cccare-vz-${DEBIAN_RELEASE}`,
    'local-hostname: debian-vm',
    ''
  ].join('\n');

  const mirrorCmd = aptMirror
    ? `  - sed -i 's|http://deb.debian.org|${aptMirror}|g; s|https://deb.debian.org|${aptMirror}|g' /etc/apt/sources.list /etc/apt/sources.list.d/*.sources 2>/dev/null || true\n`
    : '';

  const userData = `#cloud-config
hostname: debian-vm
manage_etc_hosts: true
package_upgrade: false
write_files:
  - path: /usr/local/bin/cccare-vz-agent.py
    permissions: '0755'
    encoding: b64
    content: ${agentB64}
  - path: /etc/docker/daemon.json
    permissions: '0644'
    content: |
      {
        "bip": "172.17.0.1/16",
        "iptables": true,
        "live-restore": false,
        "log-driver": "json-file",
        "log-opts": { "max-size": "10m", "max-file": "2" }
      }
  - path: /etc/systemd/system/cccare-virtiofs.service
    permissions: '0644'
    content: |
      [Unit]
      Description=Mount CC Care VirtioFS shares
      After=local-fs.target
      Before=docker.service

      [Service]
      Type=oneshot
      RemainAfterExit=yes
      ExecStart=/bin/sh -c 'modprobe virtiofs 2>/dev/null || true; mkdir -p /mnt/cccare /mnt/cccare-static /mnt/cccare-slots; (mountpoint -q /mnt/cccare || mount -t virtiofs cccare /mnt/cccare || true); (mountpoint -q /mnt/cccare-static || mount -t virtiofs cccare-static /mnt/cccare-static || true)'

      [Install]
      WantedBy=multi-user.target
  - path: /etc/systemd/system/cccare-docker-vsock.service
    permissions: '0644'
    content: |
      [Unit]
      Description=Expose Docker Unix socket over Virtio vsock
      After=docker.service cccare-virtiofs.service
      Requires=docker.service

      [Service]
      Type=simple
      Restart=always
      RestartSec=1
      ExecStart=/usr/bin/socat VSOCK-LISTEN:2375,fork,reuseaddr UNIX-CONNECT:/run/docker.sock

      [Install]
      WantedBy=multi-user.target
  - path: /etc/systemd/system/cccare-vz-agent.service
    permissions: '0644'
    content: |
      [Unit]
      Description=CC Care VZ vsock port forwarder
      After=docker.service cccare-virtiofs.service
      Requires=docker.service

      [Service]
      Type=simple
      Restart=always
      RestartSec=1
      ExecStart=/usr/bin/python3 /usr/local/bin/cccare-vz-agent.py

      [Install]
      WantedBy=multi-user.target
runcmd:
${mirrorCmd}  - echo CCCARE_VZ_BOOTSTRAP_APT > /dev/hvc0
  - DEBIAN_FRONTEND=noninteractive apt-get update
  - DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends docker.io docker-cli socat python3 ca-certificates
  - systemctl daemon-reload
  - systemctl enable --now cccare-virtiofs.service docker.service cccare-docker-vsock.service cccare-vz-agent.service
  - |
    {
      echo CCCARE_VZ_BOOTSTRAP_IMAGE
      echo "[cccare-bootstrap] kernel=$(uname -a)"
      echo "[cccare-bootstrap] mountpoint /mnt/cccare:"
      mount | grep virtiofs || echo "[cccare-bootstrap] virtiofs NOT mounted"
      ls -la /mnt/cccare /mnt/cccare/strict-recipe 2>&1 || true
      if [ -d /mnt/cccare/strict-recipe ]; then
        docker build -t cccare-strict:6 --label local.cac.strict.env.image=6 /mnt/cccare/strict-recipe 2>&1 || echo "[cccare-bootstrap] docker build failed with $?"
      else
        echo "[cccare-bootstrap] /mnt/cccare/strict-recipe not found"
      fi
      docker images 2>&1 || true
    } | tee -a /var/log/cccare-bootstrap.log > /dev/hvc0 2>&1 || true
  - sync
  - touch /var/lib/cccare-vz-ready
  - systemctl poweroff
`;

  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(outDir, 'meta-data'), metaData, { mode: 0o600 });
  fs.writeFileSync(path.join(outDir, 'user-data'), userData, { mode: 0o600 });
}

function createSeedIso(sourceDir, outIso, deps = {}) {
  try { fs.unlinkSync(outIso); } catch {}
  (deps.execFileSync || cp.execFileSync)(
    '/usr/bin/hdiutil',
    ['makehybrid', '-iso', '-joliet', '-default-volume-name', 'cidata', '-o', outIso, sourceDir],
    { stdio: 'pipe', timeout: 30000 }
  );
  // hdiutil may append .iso if not already ending with .iso
  if (!fs.existsSync(outIso) && fs.existsSync(outIso + '.iso')) {
    fs.renameSync(outIso + '.iso', outIso);
  }
  fs.chmodSync(outIso, 0o600);
}

function extractBaseDisk(base, targetRawPath, diskGiB, deps = {}) {
  const tmpDir = fs.mkdtempSync(path.join(vzDir(), '.extract-'));
  try {
    let rawSrc = base.path;
    if (base.format === 'tar.xz') {
      (deps.execFileSync || cp.execFileSync)(
        '/usr/bin/tar',
        ['-xJf', base.path, '-C', tmpDir],
        { stdio: 'pipe', timeout: 180000 }
      );
      const extracted = path.join(tmpDir, 'disk.raw');
      if (!fs.existsSync(extracted)) {
        throw Error('Debian 镜像压缩包内缺少 disk.raw');
      }
      if (hashFileSha512(extracted, DEBIAN_IMAGE.maxRawBytes).sha512 !== DEBIAN_IMAGE.rawSha512) {
        throw Error('解压后的 disk.raw SHA-512 校验未通过');
      }
      rawSrc = extracted;
    } else {
      if (hashFileSha512(rawSrc, DEBIAN_IMAGE.maxRawBytes).sha512 !== DEBIAN_IMAGE.rawSha512) {
        throw Error('本地 disk.raw SHA-512 校验未通过');
      }
    }
    const tmpDisk = path.join(vzDir(), `.disk-${crypto.randomBytes(4).toString('hex')}.raw`);
    fs.copyFileSync(rawSrc, tmpDisk);
    const targetBytes = diskGiB * 1024 * 1024 * 1024;
    const curSize = fs.statSync(tmpDisk).size;
    if (targetBytes > curSize) {
      fs.truncateSync(tmpDisk, targetBytes);
    }
    fs.chmodSync(tmpDisk, 0o600);
    fs.renameSync(tmpDisk, targetRawPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function buildHelperConfig({
  settings,
  bootstrapNat = false,
  seedIso = null,
  shares = {},
  staticShares = null,
  slotCount = 0,
  diskFile = null,
  efiFile = null,
  consoleFile = null,
  customSocketPaths = null,
  customPidFile = null
}) {
  const sp = customSocketPaths || socketPaths();
  io.mkdir(vzDir());
  if (sp.dir === vzDir() || sp.dir.startsWith(vzDir() + path.sep)) {
    io.mkdir(sp.dir);
  } else {
    fs.mkdirSync(sp.dir, { recursive: true, mode: 0o700 });
  }
  return {
    diskPath: diskFile || diskPath(),
    efiStorePath: efiFile || efiStorePath(),
    machineIdPath: machineIdPath(),
    seedIsoPath: seedIso || null,
    consoleLogPath: consoleFile || consoleLogPath(),
    controlSocketPath: sp.controlSocketPath,
    dockerSocketPath: sp.dockerSocketPath,
    pidFile: customPidFile || pidPath(),
    cpus: settings.cpus,
    memoryBytes: settings.memoryGiB * 1024 * 1024 * 1024,
    bootstrapNat: Boolean(bootstrapNat),
    shares,
    staticShares: staticShares || undefined,
    slotCount: bootstrapNat ? 0 : slotCount,
    idleTimeoutSeconds: bootstrapNat ? 0 : settings.idleTimeoutSeconds
  };
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function sleepAbortable(ms, signal) {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.reject(Error('内置虚拟机准备已取消'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(Error('内置虚拟机准备已取消'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function waitForGuestReady(deps = {}) {
  const deadline = Date.now() + (deps.readyTimeoutMs || 60000);
  let lastErr = '内置虚拟机启动超时';
  while (Date.now() < deadline) {
    if (deps.signal?.aborted) throw Error('内置虚拟机准备已取消');
    try {
      const req = controlRequest({ op: 'guest_rpc', port: 2376, payload: { op: 'ping' } }, { ...deps, timeoutMs: 3000 });
      const resp = deps.signal
        ? await Promise.race([
            req,
            new Promise((_, reject) => {
              if (deps.signal.aborted) return reject(Error('内置虚拟机准备已取消'));
              deps.signal.addEventListener('abort', () => reject(Error('内置虚拟机准备已取消')), { once: true });
            })
          ])
        : await req;
      if (resp && resp.ok === true && resp.dockerReady === true) {
        return resp;
      }
      lastErr = resp?.error || '等待 VM 内容器引擎就绪';
    } catch (e) {
      if (deps.signal?.aborted) throw Error('内置虚拟机准备已取消');
      lastErr = e.message;
    }
    await sleepAbortable(500, deps.signal);
  }
  throw Error(`内置虚拟机未能在超时内就绪：${lastErr}`);
}

async function withStartLock(fn, deps = {}) {
  io.mkdir(vzDir());
  const lock = startLockPath();
  const token = crypto.randomBytes(8).toString('hex');
  const deadline = Date.now() + (deps.readyTimeoutMs || 60000);
  let acquired = false;
  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(lock, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() }));
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let alive = false;
      try {
        const old = privateJSON(lock);
        alive = isPidAlive(old.pid);
      } catch {}
      if (!alive) {
        try { fs.unlinkSync(lock); } catch {}
        continue;
      }
      await sleep(150);
    }
  }
  if (!acquired) {
    throw Error('等待另一个进程唤醒内置 Apple 虚拟机超时，请稍后重试');
  }
  try {
    return await fn();
  } finally {
    try {
      if (fs.existsSync(lock) && privateJSON(lock).token === token) fs.unlinkSync(lock);
    } catch {}
  }
}

async function ensureRunning(deps = {}) {
  const sup = checkSupport(deps);
  if (!sup.available) throw Error(sup.reason);
  const receipt = readVmReceipt();
  if (!receipt || (!deps.allowOutdatedRecipe && receipt.recipeHash !== bootstrapRecipeHash())) {
    throw Error('内置 Apple 虚拟机尚未准备，或需要更新。请先在 CC Care 中准备内置虚拟机。');
  }

  const sp = deps.socketPaths || socketPaths();
  const checkLive = async () => {
    const existingPid = runningPid();
    if (existingPid && fs.existsSync(sp.controlSocketPath) && fs.existsSync(sp.dockerSocketPath)) {
      try {
        const st = await controlRequest({ op: 'status' }, { ...deps, socketPaths: sp, timeoutMs: 2500 });
        if (st && st.ok && st.state === 'running' && st.bootstrapNat !== true) {
          return {
            pid: existingPid,
            controlSocketPath: sp.controlSocketPath,
            dockerSocketPath: sp.dockerSocketPath,
            uname: receipt.uname || null
          };
        }
      } catch {}
    }
    return null;
  };

  const already = await checkLive();
  if (already) return already;

  return withStartLock(async () => {
    const raced = await checkLive();
    if (raced) return raced;

    const settings = readSettings();
    io.mkdir(sessionFilesRoot());
    // Normal runtime boot NEVER enables bootstrapNat!
    // session-files parent dir is mounted once on immutable cccare-static;
    // dynamic project/config directories use independent slot-0..slot-23 devices.
    const helperCfg = buildHelperConfig({
      settings,
      bootstrapNat: false,
      seedIso: null,
      shares: {},
      staticShares: { 'session-files': { path: sessionFilesRoot(), readOnly: true } },
      slotCount: SLOT_COUNT,
      customSocketPaths: sp
    });
    io.write(configPath(), helperCfg);

    const child = (deps.spawn || cp.spawn)(sup.helperBinary, ['run', '--config', configPath()], {
      detached: true,
      stdio: 'ignore'
    });
    child.unref();

    const ping = await (deps.waitForGuestReady || waitForGuestReady)({ ...deps, socketPaths: sp });
    if (ping.uname && ping.uname !== receipt.uname) {
      io.write(vmReceiptPath(), { ...receipt, uname: ping.uname });
    }
    return {
      pid: runningPid() || child.pid,
      controlSocketPath: sp.controlSocketPath,
      dockerSocketPath: sp.dockerSocketPath,
      uname: ping.uname || receipt.uname || null
    };
  }, deps);
}

async function stop(deps = {}) {
  const sp = deps.socketPaths || socketPaths();
  const pFile = deps.pidFile || pidPath();
  const pid = runningPid(pFile);
  if (fs.existsSync(sp.controlSocketPath)) {
    try {
      await controlRequest({ op: 'stop' }, { ...deps, socketPaths: sp, timeoutMs: 4000 });
    } catch {}
  } else if (pid) {
    try { process.kill(pid, 'SIGTERM'); } catch {}
  }
  const deadline = Date.now() + (deps.stopTimeoutMs || 18000);
  while (Date.now() < deadline) {
    if (!runningPid(pFile)) break;
    await sleep(300);
  }
  const leftover = runningPid(pFile);
  if (leftover) {
    try { process.kill(leftover, 'SIGKILL'); } catch {}
  }
  for (const f of [sp.controlSocketPath, sp.dockerSocketPath, pFile]) {
    try { fs.unlinkSync(f); } catch {}
  }
  if (!deps.keepSessionFiles) {
    try { fs.rmSync(sessionFilesRoot(), { recursive: true, force: true }); } catch {}
    try { fs.unlinkSync(sharesStatePath()); } catch {}
  }
  return { stopped: true };
}

async function hasActiveContainers(deps = {}) {
  if (deps.checkActiveContainers) return deps.checkActiveContainers();
  const sp = deps.socketPaths || socketPaths();
  const pid = runningPid();
  if (pid) {
    if (!fs.existsSync(sp.dockerSocketPath)) {
      return {
        active: true,
        unknown: true,
        count: 0,
        reason: '内置虚拟机进程仍在运行，但容器接口不可达，无法核实是否有活动容器；请先手动停止内置虚拟机后再试'
      };
    }
    try {
      const docker = require('./docker-engine-client.cjs');
      const res = await docker.request(sp.dockerSocketPath, 'GET', '/containers/json', { timeoutMs: 3000 });
      if (res.statusCode !== 200 || !Array.isArray(res.json)) {
        return {
          active: true,
          unknown: true,
          count: 0,
          reason: `内置虚拟机正在运行，但无法核实容器状态（HTTP ${res.statusCode}）；请先手动停止内置虚拟机后再试`
        };
      }
      if (res.json.length > 0) {
        return { active: true, count: res.json.length, reason: '内置虚拟机当前仍有运行中的隔离容器，请先退出所有容器会话后再重新准备' };
      }
    } catch (err) {
      return {
        active: true,
        unknown: true,
        count: 0,
        reason: `内置虚拟机正在运行，但查询容器状态失败（${err.message}）；请先手动停止内置虚拟机后再试`
      };
    }
  }
  try {
    const strict = require('./strict-container.cjs');
    for (const prof of cfg.profiles()) {
      const st = strict.state(prof.name);
      if (st.sessions.some(x => x.context === 'embedded-vz')) {
        return { active: true, count: st.sessions.length, reason: `环境 ${prof.name} 仍有未清理的内置虚拟机隔离容器会话记录，请先停止后再重新准备` };
      }
    }
  } catch {}
  return { active: false, count: 0, reason: '' };
}

async function verifyStagedStrictImage(dockerSocketPath) {
  const strict = require('./strict-container.cjs');
  const docker = require('./docker-engine-client.cjs');
  const res = await docker.request(dockerSocketPath, 'GET', `/images/${encodeURIComponent(strict.IMAGE)}/json`, { timeoutMs: 10000 });
  if (res.statusCode !== 200) {
    throw Error(`新系统盘缺少隔离基础镜像 ${strict.IMAGE}（HTTP ${res.statusCode}）`);
  }
  const imageId = res.json?.Id || '';
  const ver = res.json?.Config?.Labels?.['local.cac.strict.env.image'];
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId) || ver !== String(strict.IMAGE_VERSION)) {
    throw Error(`新系统盘内的隔离基础镜像 ${strict.IMAGE} 标签或标识未通过核对`);
  }
  return imageId;
}

function restoreBackupFiles() {
  const pairs = [
    [prevDiskPath(), diskPath()],
    [prevEfiStorePath(), efiStorePath()],
    [prevVmReceiptPath(), vmReceiptPath()]
  ];
  let restored = false;
  for (const [src, dst] of pairs) {
    if (fs.existsSync(src)) {
      fs.renameSync(src, dst);
      restored = true;
    }
  }
  const prevImg = prevImageReceiptPath();
  const liveImg = liveImageReceiptPath();
  if (fs.existsSync(prevImg)) {
    io.mkdir(path.dirname(liveImg));
    fs.renameSync(prevImg, liveImg);
    restored = true;
  } else if (restored && fs.existsSync(liveImg)) {
    // Old disk had no matching image receipt; remove the new disk's mismatched receipt
    try { fs.unlinkSync(liveImg); } catch {}
  }
  return restored;
}

async function rollbackPreparedDisk(deps = {}) {
  if (!fs.existsSync(prevDiskPath())) {
    throw Error('没有可回退的上一版内置虚拟机系统盘备份');
  }
  const active = await hasActiveContainers(deps);
  if (active.active) throw Error(active.reason);
  await stop(deps);
  restoreBackupFiles();
  return status(deps);
}

function reportBootstrapProgress(consoleFile, deps) {
  let previous = '';
  return () => {
    let fd;
    let lines;
    try {
      fd = fs.openSync(consoleFile, 'r');
      const size = fs.fstatSync(fd).size;
      const tail = Buffer.alloc(Math.min(size, 32 * 1024));
      const count = fs.readSync(fd, tail, 0, tail.length, size - tail.length);
      lines = tail.subarray(0, count).toString('utf8').split(/\r?\n/);
    } catch {
      return;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    let detail = '';
    for (const line of lines) {
      if (line.includes('CCCARE_VZ_BOOTSTRAP_APT')) detail = '正在下载并安装 Debian 容器引擎和系统组件…';
      if (line.includes('CCCARE_VZ_BOOTSTRAP_IMAGE')) detail = '正在构建隔离容器基础镜像…';
      const step = /^Step (\d{1,2})\/(\d{1,2}) : (FROM|RUN|COPY|WORKDIR|ENV|ENTRYPOINT|CMD)\b/.exec(line);
      if (step) {
        const phase = step[3] === 'FROM' ? '获取基础镜像' : step[3] === 'RUN' && line.includes('apt-get install') ? '下载并安装镜像内的软件包' : '写入镜像配置';
        detail = `正在构建隔离容器基础镜像（${step[1]}/${step[2]}）：${phase}…`;
      }
    }
    if (detail && detail !== previous) {
      previous = detail;
      emitEvent(deps, { stage: 'bootstrap', detail });
    }
  };
}

async function runBootstrap(helper, config, consoleFile, deps) {
  if (deps.signal?.aborted) throw Error('内置虚拟机初始化已取消');
  try {
    await new Promise((resolve, reject) => {
      const child = (deps.spawn || cp.spawn)(helper, ['run', '--config', config, '--allow-bootstrap-nat'],
        { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderrText = '', stopped, force;
      const update = reportBootstrapProgress(consoleFile, deps);
      const poll = setInterval(update, 1000);
      const stopChild = reason => {
        if (stopped) return;
        stopped = Error(reason);
        try { child.kill('SIGTERM'); } catch {}
        force = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 20000);
        force.unref?.();
      };
      const cancel = () => stopChild('内置虚拟机初始化已取消');
      const timer = setTimeout(() => stopChild('内置虚拟机初始化超时，请检查网络连接后重试'),
        deps.bootstrapTimeoutMs || 1800000);
      const finish = err => {
        clearTimeout(timer);
        clearTimeout(force);
        clearInterval(poll);
        process.off('SIGINT', cancel);
        process.off('SIGTERM', cancel);
        deps.signal?.removeEventListener('abort', cancel);
        update();
        if (err) reject(err);
        else resolve();
      };
      child.stderr?.on('data', b => { stderrText = (stderrText + b.toString('utf8')).slice(-4096); });
      child.once('error', finish);
      child.once('exit', code => finish(stopped || (code === 0 ? null
        : Error(`内置虚拟机初始化失败（exit ${code}）：${stderrText.trim() || '请查看 bootstrap-console.log'}`))));
      process.on('SIGINT', cancel);
      process.on('SIGTERM', cancel);
      deps.signal?.addEventListener('abort', cancel, { once: true });
    });
  } finally {
    // The verification boot has its own console and can overwrite the staging log.
    if (fs.existsSync(consoleFile)) {
      try { fs.copyFileSync(consoleFile, path.join(vzDir(), 'bootstrap-console.log')); } catch {}
    }
  }
}

async function prepare(deps = {}) {
  const sup = checkSupport(deps);
  if (!sup.available) throw Error(sup.reason);
  io.mkdir(vzDir());

  // Prevent concurrent prepares
  const lock = prepareLockPath();
  if (fs.existsSync(lock)) {
    try {
      const old = privateJSON(lock);
      if (isPidAlive(old.pid)) throw Error('内置虚拟机正在准备中，请等待完成');
    } catch (e) {
      if (e.message.includes('正在准备')) throw e;
    }
    try { fs.unlinkSync(lock); } catch {}
  }
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 });

  const stageDir = fs.mkdtempSync(path.join(vzDir(), '.prepare-'));
  const seedDir = path.join(stageDir, 'seed');
  const stageSockDir = fs.mkdtempSync(path.join('/tmp', 'cccare-vzp-'));
  fs.chmodSync(stageSockDir, 0o700);
  const stageSp = {
    dir: stageSockDir,
    controlSocketPath: path.join(stageSockDir, 'c.sock'),
    dockerSocketPath: path.join(stageSockDir, 'd.sock')
  };
  const nextDisk = path.join(stageDir, 'disk.raw');
  const nextEfi = path.join(stageDir, 'efi-vars.fd');
  const nextSeedIso = path.join(stageDir, 'cidata.iso');
  const nextConfig = path.join(stageDir, 'config.json');
  const nextConsole = path.join(stageDir, 'console.log');
  const nextPid = path.join(stageSockDir, 'vz.pid');

  const abortController = new AbortController();
  let cancelled = false;
  let committing = false;
  let activeVerifyChild = null;
  const signalVerifyChild = sig => {
    const ch = activeVerifyChild;
    if (!ch) return;
    if (typeof ch.pid === 'number' && ch.pid > 0) {
      try { process.kill(-ch.pid, sig); } catch {}
    }
    try { ch.kill?.(sig); } catch {}
  };
  const waitForChildExit = (ch, ms) => new Promise(resolve => {
    if (ch.exitCode !== null || ch.signalCode !== null) return resolve();
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        clearTimeout(t);
        ch.off?.('exit', finish);
        resolve();
      }
    };
    ch.once('exit', finish);
    // Intentionally kept ref'd (and cleared on exit) so Node's event loop stays alive
    // until the verify helper exits or SIGKILL escalation runs.
    const t = setTimeout(finish, ms);
  });
  const stopVerifyChild = async () => {
    const ch = activeVerifyChild;
    if (!ch) return;
    const isRealRunning = typeof ch.pid === 'number' && ch.pid > 0 && ch.exitCode === null && ch.signalCode === null;
    if (!isRealRunning) return;
    ch.ref?.();
    const killWaitMs = Math.max(50, Number(deps.verifyKillTimeoutMs) || 2500);
    const sigtermDone = waitForChildExit(ch, killWaitMs);
    signalVerifyChild('SIGTERM');
    await sigtermDone;
    if (ch.exitCode === null && ch.signalCode === null) {
      const sigkillDone = waitForChildExit(ch, 1000);
      signalVerifyChild('SIGKILL');
      await sigkillDone;
    }
  };
  const onSignal = () => {
    if (committing) return;
    cancelled = true;
    abortController.abort();
    signalVerifyChild('SIGTERM');
  };
  const externalSignal = deps.signal;
  if (externalSignal?.aborted) onSignal();
  externalSignal?.addEventListener('abort', onSignal, { once: true });
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  const stageDeps = { ...deps, signal: abortController.signal };

  try {
    if (cancelled) throw Error('内置虚拟机准备已取消');
    // 1. Refuse before touching anything if existing VM has active sessions/containers
    const activeBefore = await hasActiveContainers(deps);
    if (activeBefore.active) throw Error(activeBefore.reason);

    // 2. Download/verify base image while keeping any existing VM & disk intact
    const base = await (deps.downloadBaseImage || downloadBaseImage)(stageDeps);
    if (cancelled) throw Error('内置虚拟机准备已取消');
    const settings = readSettings();

    // 3. Extract and bootstrap onto an isolated staging disk (never overwrites live disk.raw)
    emitEvent(deps, { stage: 'disk', detail: '正在独立新系统盘上解压并初始化稀疏磁盘…' });
    (deps.extractBaseDisk || extractBaseDisk)(base, nextDisk, settings.diskGiB, stageDeps);
    if (cancelled) throw Error('内置虚拟机准备已取消');

    emitEvent(deps, { stage: 'seed', detail: '正在生成一次性离线引导配置…' });
    buildCloudInitFiles(seedDir, { aptMirror: deps.aptMirror || process.env.CAC_DEBIAN_MIRROR || '' });
    (deps.createSeedIso || createSeedIso)(seedDir, nextSeedIso, stageDeps);
    if (cancelled) throw Error('内置虚拟机准备已取消');

    const strictRecipeDir = path.join(__dirname, 'strict');
    const bootstrapCfg = buildHelperConfig({
      settings,
      bootstrapNat: true,
      seedIso: nextSeedIso,
      shares: { 'strict-recipe': { path: strictRecipeDir, readOnly: true } },
      diskFile: nextDisk,
      efiFile: nextEfi,
      consoleFile: nextConsole,
      customSocketPaths: stageSp,
      customPidFile: nextPid
    });
    io.write(nextConfig, bootstrapCfg);

    emitEvent(deps, { stage: 'bootstrap', detail: '正在独立新盘上启动 Debian 虚拟机安装容器引擎并构建基础镜像…' });
    await runBootstrap(sup.helperBinary, nextConfig, nextConsole, stageDeps);
    if (cancelled) throw Error('内置虚拟机准备已取消');
    // Remove seed ISO permanently before air-gapped verification boot on the staging disk
    try { fs.unlinkSync(nextSeedIso); } catch {}

    // 4. Verify the staged disk in air-gapped mode BEFORE touching the existing live disk!
    emitEvent(deps, { stage: 'verify', detail: '正在对新系统盘进行无外网开机核对与基础镜像检查…' });
    const stageSessionFiles = path.join(stageDir, 'session-files');
    fs.mkdirSync(stageSessionFiles, { recursive: true, mode: 0o700 });
    const verifyCfg = buildHelperConfig({
      settings,
      bootstrapNat: false,
      seedIso: null,
      shares: {},
      staticShares: { 'session-files': { path: stageSessionFiles, readOnly: true } },
      slotCount: SLOT_COUNT,
      diskFile: nextDisk,
      efiFile: nextEfi,
      consoleFile: nextConsole,
      customSocketPaths: stageSp,
      customPidFile: nextPid
    });
    io.write(nextConfig, verifyCfg);

    let verifiedUname = null;
    let verifiedImageId = null;
    const verifyChild = (deps.spawn || cp.spawn)(
      sup.helperBinary,
      ['run', '--config', nextConfig],
      { detached: true, stdio: 'ignore' }
    );
    activeVerifyChild = verifyChild;
    try {
      if (cancelled) throw Error('内置虚拟机准备已取消');
      const ping = await (deps.waitForGuestReady || waitForGuestReady)({ ...stageDeps, socketPaths: stageSp });
      if (cancelled) throw Error('内置虚拟机准备已取消');
      verifiedUname = ping.uname || null;
      if (verifiedUname && /orbstack/i.test(verifiedUname)) {
        throw Error(`内核核对异常：检测到意外内核版本 ${verifiedUname}`);
      }
      if (ping.slotMountSupported === false || ping.staticReady === false) {
        throw Error('新系统盘未正确挂载静态共享或独立槽位服务');
      }
      verifiedImageId = await (deps.verifyStagedImage || verifyStagedStrictImage)(stageSp.dockerSocketPath);
      if (cancelled) throw Error('内置虚拟机准备已取消');
    } finally {
      if (cancelled) signalVerifyChild('SIGTERM');
      await stop({ ...deps, socketPaths: stageSp, pidFile: nextPid, keepSessionFiles: true, stopTimeoutMs: cancelled ? 3000 : deps.stopTimeoutMs });
      await stopVerifyChild();
      activeVerifyChild = null;
    }

    if (cancelled) throw Error('内置虚拟机准备已取消');
    // 5. Re-check active containers before atomic swap, then back up old disk and switch
    const activeSwap = await hasActiveContainers(deps);
    if (cancelled) throw Error('内置虚拟机准备已取消');
    if (activeSwap.active) throw Error(activeSwap.reason);
    await stop(deps);
    if (cancelled) throw Error('内置虚拟机准备已取消');

    committing = true;
    emitEvent(deps, { stage: 'commit', detail: '正在提交新系统盘，本步不可中断…' });

    const hadPrevDisk = fs.existsSync(diskPath());
    const hadPrevEfi = fs.existsSync(efiStorePath());
    const hadPrevReceipt = fs.existsSync(vmReceiptPath());
    const hadPrevImageReceipt = fs.existsSync(liveImageReceiptPath());
    if (hadPrevDisk) {
      try { fs.unlinkSync(prevDiskPath()); } catch {}
      fs.renameSync(diskPath(), prevDiskPath());
    }
    if (hadPrevEfi) {
      try { fs.unlinkSync(prevEfiStorePath()); } catch {}
      fs.renameSync(efiStorePath(), prevEfiStorePath());
    }
    if (hadPrevReceipt) {
      try { fs.unlinkSync(prevVmReceiptPath()); } catch {}
      fs.renameSync(vmReceiptPath(), prevVmReceiptPath());
    }
    try { fs.unlinkSync(prevImageReceiptPath()); } catch {}
    if (hadPrevImageReceipt) {
      fs.renameSync(liveImageReceiptPath(), prevImageReceiptPath());
    }

    const strict = require('./strict-container.cjs');
    const recipe = bootstrapRecipeHash();
    try {
      fs.renameSync(nextDisk, diskPath());
      if (fs.existsSync(nextEfi)) fs.renameSync(nextEfi, efiStorePath());
      if (fs.existsSync(nextConsole)) {
        try { fs.copyFileSync(nextConsole, consoleLogPath()); } catch {}
      }
      io.write(vmReceiptPath(), {
        schema: 1,
        imageRelease: DEBIAN_IMAGE.release,
        baseSha512: DEBIAN_IMAGE.rawSha512,
        recipeHash: recipe,
        diskGiB: settings.diskGiB,
        uname: verifiedUname,
        imageId: verifiedImageId,
        previousBackupAvailable: hadPrevDisk,
        provisionedAt: new Date().toISOString()
      });
      strict.writeEmbeddedVzImageReceipt(verifiedImageId);
      if (!deps.skipFinalStart) {
        await (deps.ensureRunning || ensureRunning)(deps);
      }
    } catch (swapErr) {
      // Automatically roll back to the previous disk and both receipts if post-swap startup fails
      if (hadPrevDisk) {
        try { await stop(deps); } catch {}
        try { fs.unlinkSync(diskPath()); } catch {}
        try { fs.unlinkSync(efiStorePath()); } catch {}
        try { fs.unlinkSync(vmReceiptPath()); } catch {}
        try { fs.unlinkSync(liveImageReceiptPath()); } catch {}
        try { restoreBackupFiles(); } catch {}
      }
      throw swapErr;
    }

    emitEvent(deps, { stage: 'ready', uname: verifiedUname });
    return status(deps);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    externalSignal?.removeEventListener('abort', onSignal);
    if (fs.existsSync(nextConsole)) {
      try { fs.copyFileSync(nextConsole, consoleLogPath()); } catch {}
    }
    try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(stageSockDir, { recursive: true, force: true }); } catch {}
    try {
      if (fs.existsSync(lock) && privateJSON(lock).pid === process.pid) fs.unlinkSync(lock);
    } catch {}
  }
}

async function syncShares(sharesMap, deps = {}) {
  return controlRequest({ op: 'sync_shares', shares: sharesMap }, deps);
}

async function withSharesLock(fn, deps = {}) {
  io.mkdir(vzDir());
  const lock = sharesLockPath();
  const token = crypto.randomBytes(8).toString('hex');
  const deadline = Date.now() + (deps.sharesLockTimeoutMs || 30000);
  let acquired = false;
  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(lock, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() }));
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let alive = false;
      try {
        const old = privateJSON(lock);
        alive = isPidAlive(old.pid);
      } catch {}
      if (!alive) {
        try { fs.unlinkSync(lock); } catch {}
        continue;
      }
      await sleep(50);
    }
  }
  if (!acquired) {
    throw Error('等待内置虚拟机共享目录槽位锁超时，请稍后重试');
  }
  try {
    return await fn();
  } finally {
    try {
      if (fs.existsSync(lock) && privateJSON(lock).token === token) fs.unlinkSync(lock);
    } catch {}
  }
}

async function bindSlot(slot, hostPath, readOnly, deps = {}) {
  const res = await controlRequest({ op: 'set_slot', slot, path: hostPath, readOnly: Boolean(readOnly) }, deps);
  if (!res?.ok) throw Error(res?.error || `内置虚拟机绑定槽位 ${slot} 失败`);
  const mounted = await controlRequest({ op: 'guest_rpc', port: 2376, payload: { op: 'mount_slot', slot } }, deps);
  if (!mounted?.ok) {
    try { await controlRequest({ op: 'clear_slot', slot }, { ...deps, timeoutMs: 3000 }); } catch {}
    throw Error(mounted?.error || `内置虚拟机挂载槽位 ${slot} 失败`);
  }
  return mounted.mountpoint || `/mnt/cccare-slots/s${slot}`;
}

async function releaseSlot(slot, deps = {}) {
  const unmounted = await controlRequest({ op: 'guest_rpc', port: 2376, payload: { op: 'umount_slot', slot } }, { ...deps, timeoutMs: 5000 });
  if (!unmounted?.ok) {
    return { released: false, busy: Boolean(unmounted?.busy), error: unmounted?.error || 'umount failed' };
  }
  const cleared = await controlRequest({ op: 'clear_slot', slot }, { ...deps, timeoutMs: 5000 });
  return { released: Boolean(cleared?.ok), busy: false, slot };
}

async function allowPort(hostPort, deps = {}) {
  const res = await controlRequest({ op: 'allow_port', hostPort }, deps);
  if (!res?.ok) throw Error(res?.error || '无法注册内置虚拟机宿主机端口通道');
  // Guest close_port wakes select(..., 1.0) asynchronously; when the same Guard
  // port is reopened within ~1s after an egress teardown, retry transient EADDRINUSE.
  const retryDelayMs = Number.isFinite(deps.retryDelayMs) ? deps.retryDelayMs : 200;
  let guest = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    guest = await controlRequest({ op: 'guest_rpc', port: 2376, payload: { op: 'open', port: hostPort } }, deps);
    if (guest?.ok) return { hostPort, vsockPort: res.vsockPort };
    if (!/Address already in use|Errno 98/i.test(String(guest?.error || '')) || attempt === 7) break;
    await new Promise(r => setTimeout(r, retryDelayMs));
  }
  throw Error(guest?.error || '无法在虚拟机内开启受控转发端口');
}

async function revokePort(hostPort, deps = {}) {
  const request = deps.controlRequest || controlRequest;
  const options = { ...deps, timeoutMs: 3000 };
  const send = async payload => request(payload, options);
  const [guest, host] = await Promise.allSettled([
    send({ op: 'guest_rpc', port: 2376, payload: { op: 'close', port: hostPort } }),
    send({ op: 'revoke_port', hostPort })
  ]);
  const guestRevoked = guest.status === 'fulfilled' && guest.value?.ok === true && !Object.hasOwn(guest.value, 'raw');
  const hostRevoked = host.status === 'fulfilled' && host.value?.ok === true;
  return { revoked: guestRevoked && hostRevoked, hostPort, guestRevoked, hostRevoked };
}

async function cleanup(opts = {}, deps = {}) {
  await stop(deps);
  const removed = [];
  const targets = [
    diskPath(), prevDiskPath(),
    efiStorePath(), prevEfiStorePath(),
    seedIsoPath(),
    vmReceiptPath(), prevVmReceiptPath(),
    prevImageReceiptPath(),
    configPath(), consoleLogPath(), path.join(vzDir(), 'bootstrap-console.log'),
    sharesStatePath(), sharesLockPath(), sessionFilesRoot(), startLockPath()
  ];
  if (opts.removeBaseImage) targets.push(baseImageDir());
  for (const t of targets) {
    if (fs.existsSync(t)) {
      fs.rmSync(t, { recursive: true, force: true });
      removed.push(t);
    }
  }
  return { cleaned: true, removedCount: removed.length, identityPreserved: true, accountsPreserved: true };
}

// Explicit, lossless switch from OrbStack / Docker Desktop to built-in Apple VZ
// for an existing environment. Keeps strict/identity.json (hostname, MAC, machine-id,
// username), claude-config/.credentials.json, host-bridge.json, and extra-mounts.json
// 100% untouched. Refuses fail-closed unless target embedded-vz VM and image are verified ready.
function migrateEnvironmentToEmbeddedVZ(envName, deps = {}) {
  const n = cfg.name(envName);
  const strict = require('./strict-container.cjs');
  if (strict.backend(n) !== 'container') {
    throw Error('这个环境当前不是隔离容器模式，请先升级到隔离容器');
  }
  const target = (deps.embeddedVzReady || strict.embeddedVzReady)(deps);
  if (!target || !target.ready) {
    throw Error(target?.reason || '内置 Apple 虚拟机或其容器镜像尚未就绪，请先准备内置虚拟机后再迁移环境');
  }
  if (strict.sessionStatus(n, deps).length > 0) {
    throw Error('请先退出这个环境的所有运行中隔离容器，再切换到内置虚拟机');
  }
  const stFile = path.join(cfg.envDir(n), 'strict', 'state.json');
  const prev = strict.state(n);
  const previousContexts = prev.contexts || [];
  io.mkdir(path.dirname(stFile));
  io.write(stFile, {
    ...prev,
    contexts: ['embedded-vz'],
    sessions: [],
    migratedFrom: previousContexts.filter(x => x !== 'embedded-vz'),
    migratedAt: new Date().toISOString()
  });
  return {
    environment: n,
    context: 'embedded-vz',
    previousContexts,
    identityPreserved: true,
    loginPreserved: true
  };
}

function dirSize(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      try {
        const st = fs.lstatSync(full);
        if (st.isDirectory()) stack.push(full);
        else if (st.isFile()) {
          // On APFS sparse files (disk.raw), st.blocks * 512 reflects actual physical blocks used!
          const actual = typeof st.blocks === 'number' && st.blocks >= 0 ? st.blocks * 512 : st.size;
          total += Math.min(actual, st.size);
        }
      } catch {}
    }
  }
  return total;
}

function storageStats() {
  return {
    dir: vzDir(),
    exists: fs.existsSync(vzDir()),
    diskBytes: fs.existsSync(diskPath()) ? (() => {
      const st = fs.lstatSync(diskPath());
      return Math.min(st.blocks * 512, st.size);
    })() : 0,
    baseImageBytes: dirSize(baseImageDir()),
    totalBytes: dirSize(vzDir())
  };
}

module.exports = {
  DEBIAN_IMAGE,
  DEFAULT_SETTINGS,
  SLOT_COUNT,
  GUEST_AGENT_PY,
  vzDir,
  socketPaths,
  bootstrapRecipeHash,
  readSettings,
  writeSettings,
  normalizeSettings,
  helperBinary,
  checkSupport,
  status,
  downloadBaseImage,
  importBaseImage,
  buildCloudInitFiles,
  prepare,
  rollbackPreparedDisk,
  ensureRunning,
  stop,
  cleanup,
  hasActiveContainers,
  controlRequest,
  controlRequestSync,
  syncShares,
  withSharesLock,
  bindSlot,
  releaseSlot,
  allowPort,
  revokePort,
  migrateEnvironmentToEmbeddedVZ,
  storageStats,
  sessionFilesRoot
};
