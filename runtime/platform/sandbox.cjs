'use strict';
// Cross-platform kernel anti-bypass network sandbox adapter:
// - macOS: delegates to controller-sandbox.cjs (sandbox-exec Seatbelt)
// - Windows: delegates to cccare-wfp-service.exe (Windows Filtering Platform AppID rules)
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

function wfpBinary() {
  if (process.env.CAC_WFP_SERVICE_BIN && path.isAbsolute(process.env.CAC_WFP_SERVICE_BIN)) {
    return process.env.CAC_WFP_SERVICE_BIN;
  }
  const bundled = path.join(__dirname, '..', 'native', 'cccare-wfp-service.exe');
  return fs.existsSync(bundled) ? bundled : null;
}

function runWfp(args, deps = {}) {
  const bin = deps.binary ?? wfpBinary();
  if (!bin) {
    return { ok: false, installed: false, running: false, binaryMissing: true, error: '未找到 cccare-wfp-service.exe' };
  }
  try {
    const out = (deps.execFileSync || cp.execFileSync)(bin, args, {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    return JSON.parse(out);
  } catch (e) {
    const raw = String(e?.stdout || e?.stderr || e?.message || '').trim();
    try { return JSON.parse(raw); } catch { return { ok: false, error: raw || 'WFP 服务调用失败' }; }
  }
}

function wfpStatus(deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'win32') {
    return { supported: false, platform, mechanism: 'macos-seatbelt' };
  }
  const res = runWfp(['status'], deps);
  return {
    supported: true,
    platform: 'win32',
    mechanism: 'windows-wfp',
    installed: Boolean(res.installed),
    running: Boolean(res.running),
    environments: Number(res.environments || 0),
    binaryPresent: !res.binaryMissing,
    ...(res.error ? { error: res.error } : {})
  };
}

function buildWfpBindArgs(c, executables = []) {
  const args = ['bind-env', '--env', c.name, '--guard-port', String(c.guardPort)];
  const deny = [];
  try {
    const up = Number(new URL(c.upstream).port);
    if (Number.isInteger(up) && up >= 1024 && up !== c.guardPort) deny.push(up);
  } catch {}
  if (Number.isInteger(c?.engine?.devAcceleration?.port)) {
    deny.push(c.engine.devAcceleration.port);
  }
  for (const p of deny) args.push('--deny-port', String(p));
  for (const exe of executables) args.push('--exe', exe);
  return args;
}

function bindEnvironmentWfp(c, executables, deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'win32') return { ok: false, skipped: true };
  const list = [...new Set((executables || []).filter(Boolean))];
  if (!list.length) throw Error('WFP 绑定需要至少一个受控可执行文件路径');
  const res = runWfp(buildWfpBindArgs(c, list), deps);
  if (!res?.ok) throw Error(res?.error || '无法为环境写入 Windows WFP 防旁路规则（请先安装并启动 CCCareNetGuard 服务）');
  return res;
}

function unbindEnvironmentWfp(envName, deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'win32') return { ok: true, skipped: true };
  return runWfp(['unbind-env', '--env', envName], deps);
}

function verifyEnvironmentWfp(envName, deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'win32') return { verified: false, skipped: true };
  const res = runWfp(['verify-env', '--env', envName], deps);
  return {
    verified: Boolean(res?.verified),
    activeFilters: Number(res?.activeFilters || 0),
    expectedFilters: Number(res?.expectedFilters || 0),
    ...(res?.reason ? { reason: res.reason } : {}),
    ...(res?.error ? { error: res.error } : {})
  };
}

module.exports = {
  wfpBinary,
  wfpStatus,
  buildWfpBindArgs,
  bindEnvironmentWfp,
  unbindEnvironmentWfp,
  verifyEnvironmentWfp
};
