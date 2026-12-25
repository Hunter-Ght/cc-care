#!/usr/bin/env node
'use strict';
// Docker CLI-compatible adapter for CC Care's built-in Apple Virtualization VM (`embedded-vz`).
// Invoked by `runtime/strict-container.cjs` via `process.execPath` so the user needs
// neither OrbStack, Docker Desktop, nor any external `docker` binary on macOS.

const fs = require('node:fs');
const path = require('node:path');
const { Writable } = require('node:stream');

const cfg = require('./config.cjs');
const vz = require('./vz-runtime.cjs');
const docker = require('./docker-engine-client.cjs');
const claudeCli = require('./container-cli.cjs');

const VM_CLAUDE_DIR = '/cccare-cli';
const VM_CLAUDE_LABEL = 'local.cac.vz.claude-sha256';
const CHECK_VM_CLAUDE = String.raw`
set -eu
check() {
  test -f "$1" && test ! -L "$1" && test "$(stat -c '%u:%a:%h' "$1")" = 0:555:1 &&
    printf '%s  %s\n' "$2" "$1" | sha256sum -c --status
}
if [ "$3" = install ]; then
  check /tmp/claude "$2" || exit 21
  stage="$(mktemp "$1/.claude.XXXXXXXX")"
  trap 'rm -f -- "$stage"' EXIT
  install -m 0555 -- /tmp/claude "$stage"
  check "$stage" "$2" || exit 21
  mv -fT -- "$stage" "$1/claude"
fi
if [ ! -e "$1/claude" ] && [ ! -L "$1/claude" ]; then exit 20; fi
check "$1/claude" "$2" || exit 21
`;

function discardOutput() {
  return new Writable({ write(_chunk, _encoding, done) { done(); } });
}

async function checkVmClaude(sock, image, volume, pin, install = false) {
  const res = await docker.request(sock, 'POST', '/containers/create', { body: {
    Image: image,
    User: '0:0',
    Entrypoint: ['sh', '-c'],
    Cmd: [CHECK_VM_CLAUDE, 'cccare-claude-cache', VM_CLAUDE_DIR, pin.sha256, install ? 'install' : 'check'],
    HostConfig: {
      NetworkMode: 'none', CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'],
      ReadonlyRootfs: !install,
      Mounts: [{ Type: 'volume', Source: volume, Target: VM_CLAUDE_DIR, ReadOnly: !install, VolumeOptions: { NoCopy: true } }]
    }
  } });
  const id = res.json?.Id;
  if (res.statusCode !== 201 || !/^[0-9a-f]{64}$/.test(id)) throw Error('无法在内置虚拟机中检查 Claude 程序');
  try {
    if (install) await docker.putExecutable(sock, id, '/tmp', pin.file, 'claude', claudeCli.MAX_BYTES);
    const output = discardOutput();
    return await docker.startAndAttach(sock, id, { interactive: false, stdout: output, stderr: output });
  } finally {
    const removed = await docker.request(sock, 'DELETE', '/containers/' + id + '?force=1');
    if (removed.statusCode !== 204 && removed.statusCode !== 404) throw Error('无法清理 Claude 程序检查容器');
  }
}

async function vmClaudeMount(sock, image, spec, deps) {
  const source = /^type=bind,src=([^,]+),dst=([^,]+),readonly$/.exec(spec);
  if (!source || source[2] !== claudeCli.TARGET || !/^sha256:[0-9a-f]{64}$/.test(image)) {
    throw Error('内置虚拟机拒绝未经核对的 Claude 程序挂载');
  }
  const version = path.basename(path.dirname(path.dirname(source[1])));
  if (spec !== claudeCli.mountSpec(version, deps)) throw Error('内置虚拟机的 Claude 程序路径无法核对');
  const pin = claudeCli.verify(version, deps);
  const volume = 'cccare-claude-' + pin.sha256;
  const mountpoint = '/var/lib/docker/volumes/' + volume + '/_data';
  const volumeUrl = '/volumes/' + encodeURIComponent(volume);
  let res = await docker.request(sock, 'GET', volumeUrl);
  if (res.statusCode === 404) {
    const created = await docker.request(sock, 'POST', '/volumes/create', {
      body: { Name: volume, Driver: 'local', Labels: { [VM_CLAUDE_LABEL]: pin.sha256 } }
    });
    if (created.statusCode !== 201) throw Error('无法创建内置虚拟机的 Claude 程序卷');
    // Create can also return an existing volume, without its stored labels.
    res = await docker.request(sock, 'GET', volumeUrl);
  }
  if (res.statusCode !== 200 || res.json?.Name !== volume || res.json.Driver !== 'local' ||
      res.json.Mountpoint !== mountpoint || res.json.Labels?.[VM_CLAUDE_LABEL] !== pin.sha256 ||
      Object.keys(res.json.Options || {}).length) throw Error('内置虚拟机的 Claude 程序卷无法核对');
  // Keep the executable on the guest disk. Replacing an unrelated VirtioFS
  // share can invalidate existing file mappings on the shared device.
  let status = await checkVmClaude(sock, image, volume, pin);
  if (status === 20) status = await checkVmClaude(sock, image, volume, pin, true);
  if (status !== 0) throw Error('内置虚拟机里的 Claude 程序校验失败，已停止启动');
  return { Type: 'bind', Source: mountpoint + '/claude', Target: claudeCli.TARGET, ReadOnly: true };
}

function parseCreateOrRunFlags(args) {
  const out = {
    rm: false,
    detach: false,
    interactive: false,
    tty: false,
    readOnly: false,
    name: null,
    hostname: null,
    macAddress: null,
    network: null,
    user: null,
    workdir: null,
    entrypoint: null,
    pidsLimit: null,
    labels: {},
    capDrop: [],
    securityOpt: [],
    binds: [],
    mounts: [],
    env: [],
    image: null,
    cmd: []
  };

  let i = 0;
  while (i < args.length && args[i].startsWith('-')) {
    const f = args[i];
    if (f === '--rm') { out.rm = true; i++; }
    else if (f === '-d') { out.detach = true; i++; }
    else if (f === '-i') { out.interactive = true; i++; }
    else if (f === '-t') { out.tty = true; i++; }
    else if (f === '-it' || f === '-ti') { out.interactive = true; out.tty = true; i++; }
    else if (f === '--read-only') { out.readOnly = true; i++; }
    else if (f === '--name') { out.name = args[++i]; i++; }
    else if (f === '--hostname') { out.hostname = args[++i]; i++; }
    else if (f === '--mac-address') { out.macAddress = args[++i]; i++; }
    else if (f === '--network') { out.network = args[++i]; i++; }
    else if (f === '--user') { out.user = args[++i]; i++; }
    else if (f === '-w') { out.workdir = args[++i]; i++; }
    else if (f === '--entrypoint') { out.entrypoint = args[++i]; i++; }
    else if (f === '--pids-limit') { out.pidsLimit = Number.parseInt(args[++i], 10); i++; }
    else if (f === '--label') {
      const kv = args[++i];
      const eq = kv.indexOf('=');
      if (eq >= 0) out.labels[kv.slice(0, eq)] = kv.slice(eq + 1);
      else out.labels[kv] = '';
      i++;
    } else if (f === '--cap-drop') { out.capDrop.push(args[++i]); i++; }
    else if (f === '--security-opt') { out.securityOpt.push(args[++i]); i++; }
    else if (f === '-v') { out.binds.push(args[++i]); i++; }
    else if (f === '--mount') { out.mounts.push(args[++i]); i++; }
    else if (f === '-e') { out.env.push(args[++i]); i++; }
    else {
      throw Error(`Unsupported embedded-vz docker flag: ${f}`);
    }
  }
  out.image = args[i++] || null;
  out.cmd = args.slice(i);
  return out;
}

function extractSidecarHostPort(parsed) {
  if (parsed.entrypoint !== 'socat') return null;
  for (const arg of parsed.cmd) {
    const m = /^TCP:host\.docker\.internal:(\d{4,5})$/.exec(arg);
    if (m) {
      const port = Number.parseInt(m[1], 10);
      if (port >= 1024 && port <= 65535) return port;
    }
  }
  return null;
}

const STALE_EXITED_MS = 120000;
const sharesStatePath = () => path.join(vz.vzDir(), 'shares-state.json');

function readShareStateRaw() {
  const file = sharesStatePath();
  if (!fs.existsSync(file)) return { schema: 3, slots: {}, owners: {} };
  try {
    const raw = cfg.readJSON(file);
    if (raw && raw.schema === 3 && raw.slots && typeof raw.slots === 'object') {
      return {
        schema: 3,
        slots: { ...raw.slots },
        owners: raw.owners && typeof raw.owners === 'object' ? { ...raw.owners } : {}
      };
    }
  } catch {}
  return { schema: 3, slots: {}, owners: {} };
}

function writeShareStateRaw(state) {
  const file = sharesStatePath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  cfg.atomic(file, JSON.stringify({ schema: 3, slots: state.slots || {}, owners: state.owners || {} }), 0o600);
}

async function pruneDeadOwnersAndReleaseIdleSlots(sock, sp, state) {
  let changed = false;
  const dirsToRemove = [];
  try {
    const ps = await docker.request(sock, 'GET', '/containers/json?all=1', { timeoutMs: 3000 });
    if (ps.statusCode === 200 && Array.isArray(ps.json)) {
      const liveIds = new Set(ps.json.map(c => c.Id));
      // CC Care never restarts a workload container: each session creates, starts once and
      // removes it. An exited/dead owner is a crash leftover; remove it before releasing its
      // slots so a later manual restart can never remount a slot that now holds another folder.
      for (const c of ps.json) {
        if (!state.owners[c.Id] || !['exited', 'dead'].includes(c.State)) continue;
        // Leave a just-exited container to its own session's cleanup.
        const info = await docker.request(sock, 'GET', `/containers/${c.Id}/json`, { timeoutMs: 3000 }).catch(() => null);
        const finished = Date.parse(info?.json?.State?.FinishedAt || '');
        if (!Number.isFinite(finished) || finished <= 0 || Date.now() - finished < STALE_EXITED_MS) continue;
        const del = await docker.request(sock, 'DELETE', `/containers/${c.Id}?force=1`, { timeoutMs: 5000 }).catch(() => null);
        if (del && (del.statusCode === 204 || del.statusCode === 404)) liveIds.delete(c.Id);
      }
      for (const [cid, owner] of Object.entries(state.owners)) {
        if (!liveIds.has(cid)) {
          if (owner?.stageDir) dirsToRemove.push(owner.stageDir);
          delete state.owners[cid];
          changed = true;
        }
      }
    }
  } catch {}

  for (const d of dirsToRemove) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }

  const stillUsed = new Set();
  for (const owner of Object.values(state.owners)) {
    for (const s of owner?.slots || []) stillUsed.add(Number(s));
  }

  for (const slotKey of Object.keys(state.slots)) {
    const idx = Number(slotKey);
    if (!stillUsed.has(idx)) {
      const rel = await vz.releaseSlot(idx, { socketPaths: sp }).catch(() => ({ released: false }));
      if (rel?.released) {
        delete state.slots[slotKey];
        changed = true;
      }
    }
  }
  return changed;
}

async function createContainer(sock, sp, parsed, deps) {
  const sidecarPort = extractSidecarHostPort(parsed);
  try {
    if (sidecarPort) await vz.allowPort(sidecarPort, { socketPaths: sp });
    const cliMounts = parsed.mounts.filter(spec => spec.split(',').some(part => part === 'dst=' + claudeCli.TARGET || part === 'target=' + claudeCli.TARGET));
    if (cliMounts.length > 1) throw Error('内置虚拟机拒绝重复挂载 Claude 程序');
    // Layer 1: verified Claude binary lives on VM local disk (never VirtioFS).
    const localCli = cliMounts.length ? await vmClaudeMount(sock, parsed.image, cliMounts[0], deps) : null;
    const otherMounts = parsed.mounts.filter(spec => !cliMounts.includes(spec));

    // Layers 2 & 3: serialize slot allocation + bindSlot + container create across processes so
    // concurrent sessions never collide on a free slot and never mutate any active slot's share.
    return await vz.withSharesLock(async () => {
      let binds = parsed.binds;
      let mounts = [];
      let translated = null;
      const boundNow = [];

      try {
        let shareState = null;
        if (parsed.binds.length || otherMounts.length) {
          shareState = readShareStateRaw();
          // Always reclaim before allocating: slots are a cache held only by live containers,
          // so tasks that ended (or crashed) never keep a slot pinned.
          if (Object.keys(shareState.slots).length) {
            if (await pruneDeadOwnersAndReleaseIdleSlots(sock, sp, shareState)) {
              writeShareStateRaw(shareState);
            }
          }
          fs.mkdirSync(vz.sessionFilesRoot(), { recursive: true, mode: 0o700 });
          translated = docker.translateMountsForVZSlots({
            binds: parsed.binds,
            mounts: otherMounts,
            sessionFilesDir: vz.sessionFilesRoot(),
            existingSlots: shareState.slots,
            maxSlots: vz.SLOT_COUNT
          });
          binds = translated.binds;
          mounts = translated.mounts;

          for (const ns of translated.newSlots) {
            await vz.bindSlot(ns.slot, ns.path, ns.readOnly, { socketPaths: sp });
            boundNow.push(ns.slot);
          }
        }
        if (localCli) mounts.push(localCli);

        const hostConfig = {
          NetworkMode: parsed.network || 'default',
          CapDrop: parsed.capDrop.length ? parsed.capDrop : undefined,
          SecurityOpt: parsed.securityOpt.length ? parsed.securityOpt : undefined,
          ReadonlyRootfs: parsed.readOnly || undefined,
          AutoRemove: false,
          PidsLimit: Number.isInteger(parsed.pidsLimit) ? parsed.pidsLimit : undefined,
          Binds: binds.length ? binds : undefined,
          Mounts: mounts.length ? mounts : undefined,
          // Map host.docker.internal -> docker0 gateway ONLY on verified socat sidecars!
          // Never on workload containers (which have zero access to docker0 / bridge).
          ExtraHosts: sidecarPort ? ['host.docker.internal:172.17.0.1'] : undefined
        };

        const body = {
          Image: parsed.image,
          Hostname: parsed.hostname || undefined,
          MacAddress: parsed.macAddress || undefined,
          User: parsed.user || undefined,
          WorkingDir: parsed.workdir || undefined,
          Env: parsed.env.length ? parsed.env : undefined,
          Labels: Object.keys(parsed.labels).length ? parsed.labels : undefined,
          Entrypoint: parsed.entrypoint ? [parsed.entrypoint] : undefined,
          Cmd: parsed.cmd.length ? parsed.cmd : undefined,
          OpenStdin: parsed.interactive || undefined,
          AttachStdin: parsed.interactive || undefined,
          AttachStdout: true,
          AttachStderr: true,
          Tty: parsed.tty || undefined,
          HostConfig: hostConfig
        };

        if (parsed.network && parsed.macAddress) {
          body.NetworkingConfig = {
            EndpointsConfig: {
              [parsed.network]: { MacAddress: parsed.macAddress }
            }
          };
        }

        const qs = parsed.name ? `?name=${encodeURIComponent(parsed.name)}` : '';
        const res = await docker.request(sock, 'POST', `/containers/create${qs}`, { body });
        if (res.statusCode !== 201 || !res.json?.Id) {
          throw docker.apiError(res, '无法创建隔离容器');
        }
        const containerId = res.json.Id;
        if (translated && shareState) {
          shareState.slots = translated.slots;
          shareState.owners[containerId] = {
            name: parsed.name || null,
            stageDir: translated.stageDir || null,
            slots: translated.usedSlots || []
          };
          writeShareStateRaw(shareState);
        }
        return containerId;
      } catch (err) {
        if (translated?.stageDir) {
          try { fs.rmSync(translated.stageDir, { recursive: true, force: true }); } catch {}
        }
        for (const s of [...boundNow].reverse()) {
          try { await vz.releaseSlot(s, { socketPaths: sp }); } catch {}
        }
        throw err;
      }
    });
  } catch (err) {
    if (sidecarPort) {
      try { await vz.revokePort(sidecarPort, { socketPaths: sp }); } catch {}
    }
    throw err;
  }
}

async function releaseContainerResources(sock, sp, target, resolvedId = null) {
  await vz.withSharesLock(async () => {
    const state = readShareStateRaw();
    let changed = false;
    const dirsToRemove = [];

    for (const key of [resolvedId, target].filter(Boolean)) {
      if (state.owners[key]) {
        if (state.owners[key].stageDir) dirsToRemove.push(state.owners[key].stageDir);
        delete state.owners[key];
        changed = true;
      }
    }
    for (const [cid, owner] of Object.entries(state.owners)) {
      if (owner?.name && owner.name === target) {
        if (owner.stageDir) dirsToRemove.push(owner.stageDir);
        delete state.owners[cid];
        changed = true;
      }
    }

    for (const d of dirsToRemove) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }

    const pruned = await pruneDeadOwnersAndReleaseIdleSlots(sock, sp, state);
    if (changed || pruned) {
      writeShareStateRaw(state);
    }
  });
}

async function removeContainerAndCleanup(sock, sp, target) {
  let sidecarPort = null;
  let resolvedId = null;
  try {
    const info = await docker.request(sock, 'GET', `/containers/${encodeURIComponent(target)}/json`);
    if (info.statusCode === 200) {
      resolvedId = info.json?.Id || null;
      if (JSON.stringify(info.json?.Config?.Entrypoint) === JSON.stringify(['socat'])) {
        for (const a of info.json?.Args || []) {
          const m = /^TCP:host\.docker\.internal:(\d{4,5})$/.exec(a);
          if (m) sidecarPort = Number.parseInt(m[1], 10);
        }
      }
    }
  } catch {}
  const res = await docker.request(sock, 'DELETE', `/containers/${encodeURIComponent(target)}?force=1`);
  if (res.statusCode !== 204 && res.statusCode !== 404) throw docker.apiError(res, `rm ${target} failed`);
  if (sidecarPort) {
    const result = await vz.revokePort(sidecarPort, { socketPaths: sp });
    if (!result.revoked) process.stderr.write('未能确认内置虚拟机转发端口已撤销，容器资源继续清理。\n');
  }
  await releaseContainerResources(sock, sp, target, resolvedId);
}

async function runCommand(argv, deps = {}) {
  let args = [...argv];
  if (args[0] === '--context') {
    args = args.slice(2);
  }
  const cmd = args[0];
  const sp = deps.socketPaths || vz.socketPaths();
  const sock = deps.dockerSocketPath || sp.dockerSocketPath;
  const out = deps.stdout || process.stdout;

  if (cmd === 'version') {
    const res = await docker.request(sock, 'GET', '/version', { timeoutMs: 5000 });
    if (res.statusCode !== 200) throw docker.apiError(res, '无法连接内置虚拟机容器引擎');
    out.write(String(res.json?.Version || '') + '\n');
    return 0;
  }

  if (cmd === 'image' && args[1] === 'inspect') {
    const ref = args[2];
    const res = await docker.request(sock, 'GET', `/images/${encodeURIComponent(ref)}/json`);
    if (res.statusCode === 404) throw docker.apiError({ statusCode: 404, body: `No such image: ${ref}` }, `No such image: ${ref}`);
    if (res.statusCode !== 200) throw docker.apiError(res, 'image inspect failed');
    out.write(JSON.stringify([res.json]) + '\n');
    return 0;
  }

  if (cmd === 'inspect') {
    const target = args[1];
    const res = await docker.request(sock, 'GET', `/containers/${encodeURIComponent(target)}/json`);
    if (res.statusCode === 404) throw docker.apiError({ statusCode: 404, body: `No such container: ${target}` }, `No such container: ${target}`);
    if (res.statusCode !== 200) throw docker.apiError(res, 'container inspect failed');
    out.write(JSON.stringify([res.json]) + '\n');
    return 0;
  }

  if (cmd === 'network') {
    const sub = args[1];
    if (sub === 'inspect') {
      const name = args[2];
      const res = await docker.request(sock, 'GET', `/networks/${encodeURIComponent(name)}`);
      if (res.statusCode === 404) throw docker.apiError({ statusCode: 404, body: `network ${name} not found` }, `network ${name} not found`);
      if (res.statusCode !== 200) throw docker.apiError(res, 'network inspect failed');
      out.write(JSON.stringify([res.json]) + '\n');
      return 0;
    }
    if (sub === 'create') {
      let internal = false;
      const labels = {};
      let i = 2;
      while (i < args.length && args[i].startsWith('-')) {
        if (args[i] === '--internal') { internal = true; i++; }
        else if (args[i] === '--label') {
          const kv = args[++i];
          const eq = kv.indexOf('=');
          if (eq >= 0) labels[kv.slice(0, eq)] = kv.slice(eq + 1);
          else labels[kv] = '';
          i++;
        } else i++;
      }
      const name = args[i];
      const res = await docker.request(sock, 'POST', '/networks/create', {
        body: { Name: name, Driver: 'bridge', Internal: internal, Labels: labels, CheckDuplicate: true }
      });
      if (res.statusCode !== 201) throw docker.apiError(res, 'network create failed');
      out.write((res.json?.Id || name) + '\n');
      return 0;
    }
    if (sub === 'connect') {
      const aliases = [];
      let i = 2;
      while (i < args.length && args[i].startsWith('-')) {
        if (args[i] === '--alias') { aliases.push(args[++i]); i++; }
        else i++;
      }
      const netName = args[i];
      const containerName = args[i + 1];
      const res = await docker.request(sock, 'POST', `/networks/${encodeURIComponent(netName)}/connect`, {
        body: {
          Container: containerName,
          EndpointConfig: aliases.length ? { Aliases: aliases } : {}
        }
      });
      if (res.statusCode !== 200 && res.statusCode !== 204) throw docker.apiError(res, 'network connect failed');
      return 0;
    }
    if (sub === 'rm') {
      const name = args[2];
      const res = await docker.request(sock, 'DELETE', `/networks/${encodeURIComponent(name)}`);
      if (res.statusCode !== 204 && res.statusCode !== 404) throw docker.apiError(res, 'network rm failed');
      return 0;
    }
  }

  if (cmd === 'volume') {
    const sub = args[1];
    if (sub === 'inspect') {
      const name = args[2];
      const res = await docker.request(sock, 'GET', `/volumes/${encodeURIComponent(name)}`);
      if (res.statusCode === 404) throw docker.apiError({ statusCode: 404, body: `volume ${name} not found` }, `volume ${name} not found`);
      if (res.statusCode !== 200) throw docker.apiError(res, 'volume inspect failed');
      out.write(JSON.stringify([res.json]) + '\n');
      return 0;
    }
    if (sub === 'create') {
      const labels = {};
      let i = 2;
      while (i < args.length && args[i].startsWith('-')) {
        if (args[i] === '--label') {
          const kv = args[++i];
          const eq = kv.indexOf('=');
          if (eq >= 0) labels[kv.slice(0, eq)] = kv.slice(eq + 1);
          else labels[kv] = '';
          i++;
        } else i++;
      }
      const name = args[i];
      const res = await docker.request(sock, 'POST', '/volumes/create', { body: { Name: name, Labels: labels } });
      if (res.statusCode !== 201) throw docker.apiError(res, 'volume create failed');
      out.write((res.json?.Name || name) + '\n');
      return 0;
    }
    if (sub === 'rm') {
      const name = args[2];
      const res = await docker.request(sock, 'DELETE', `/volumes/${encodeURIComponent(name)}`);
      if (res.statusCode !== 204 && res.statusCode !== 404) throw docker.apiError(res, 'volume rm failed');
      return 0;
    }
  }

  if (cmd === 'ps') {
    const filters = {};
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--filter' && args[i + 1]) {
        const raw = args[++i];
        const eq = raw.indexOf('=');
        if (eq > 0) {
          const k = raw.slice(0, eq);
          const v = raw.slice(eq + 1);
          (filters[k] ||= []).push(v);
        }
      }
    }
    const qs = `all=1&filters=${encodeURIComponent(JSON.stringify(filters))}`;
    const res = await docker.request(sock, 'GET', `/containers/json?${qs}`);
    if (res.statusCode !== 200) throw docker.apiError(res, 'ps failed');
    const ids = (Array.isArray(res.json) ? res.json : []).map(c => c.Id);
    out.write(ids.join('\n') + (ids.length ? '\n' : ''));
    return 0;
  }

  if (cmd === 'build') {
    let tag = null;
    const labels = {};
    let i = 1;
    while (i < args.length && args[i].startsWith('-')) {
      if (args[i] === '-t') { tag = args[++i]; i++; }
      else if (args[i] === '--label') {
        const kv = args[++i];
        const eq = kv.indexOf('=');
        if (eq >= 0) labels[kv.slice(0, eq)] = kv.slice(eq + 1);
        i++;
      } else if (args[i] === '--progress') { i += 2; }
      else { i++; }
    }
    const contextDir = args[i];
    await docker.buildImage(sock, contextDir, {
      tag,
      labels,
      onLine: line => out.write(line)
    });
    return 0;
  }

  if (cmd === 'create') {
    const parsed = parseCreateOrRunFlags(args.slice(1));
    const id = await createContainer(sock, sp, parsed, deps);
    out.write(id + '\n');
    return 0;
  }

  if (cmd === 'run') {
    const parsed = parseCreateOrRunFlags(args.slice(1));
    const id = await createContainer(sock, sp, parsed, deps);
    if (parsed.detach) {
      const res = await docker.request(sock, 'POST', `/containers/${encodeURIComponent(id)}/start`);
      if (res.statusCode !== 204 && res.statusCode !== 304) throw docker.apiError(res, '无法启动后台边车容器');
      out.write(id + '\n');
      return 0;
    }
    try {
      const code = await docker.startAndAttach(sock, id, {
        interactive: parsed.interactive,
        tty: parsed.tty
      });
      return code;
    } finally {
      if (parsed.rm) {
        await removeContainerAndCleanup(sock, sp, id).catch(() => {});
      }
    }
  }

  if (cmd === 'start') {
    let interactive = false;
    let id = null;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--interactive' || args[i] === '-i') interactive = true;
      else if (args[i] === '--attach' || args[i] === '-a') continue;
      else if (!args[i].startsWith('-')) id = args[i];
    }
    if (!id) throw Error('start missing container id');
    return docker.startAndAttach(sock, id, { interactive });
  }

  if (cmd === 'exec') {
    let i = 1;
    while (i < args.length && args[i].startsWith('-')) i++;
    const id = args[i++];
    const execCmd = args.slice(i);
    if (!id || !execCmd.length) throw Error('exec missing container id or command');
    return docker.execInteractive(sock, id, execCmd);
  }

  if (cmd === 'rm') {
    const targets = args.slice(1).filter(x => !x.startsWith('-'));
    for (const t of targets) {
      await removeContainerAndCleanup(sock, sp, t);
    }
    return 0;
  }

  throw Error(`Unsupported embedded-vz docker command: ${cmd || '(empty)'}`);
}

if (require.main === module) {
  runCommand(process.argv.slice(2))
    .then(code => process.exit(code || 0))
    .catch(err => {
      process.stderr.write((err?.stderr || err?.message || String(err)) + '\n');
      process.exit(1);
    });
}

module.exports = { runCommand, parseCreateOrRunFlags, extractSidecarHostPort };
