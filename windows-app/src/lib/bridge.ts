import { invoke } from '@tauri-apps/api/core';

export interface CacResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface AppInfo {
  version: string;
  edition: string;
  platform: string;
  arch: string;
  executable?: string;
}

const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export async function runCac(args: string[], stdinText?: string): Promise<CacResult> {
  if (!isTauri()) {
    throw new Error('当前在浏览器预览模式运行；请在 Tauri Windows 客户端中调用核心命令。');
  }
  return invoke<CacResult>('run_cac', { args, stdinText: stdinText ?? null });
}

export async function runCacJson<T>(args: string[], stdinText?: string): Promise<T> {
  const res = await runCac(args, stdinText);
  if (!res.ok) {
    let msg = res.stderr.trim() || res.stdout.trim() || `命令执行失败 (退出码 ${res.exitCode})`;
    try {
      const parsed = JSON.parse(res.stdout || res.stderr);
      if (parsed?.error) msg = parsed.error;
    } catch {
      // keep raw message
    }
    throw new Error(msg);
  }
  const text = res.stdout.trim();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

export async function getAppInfo(): Promise<AppInfo> {
  if (!isTauri()) {
    return { version: '0.37.0', edition: 'open', platform: 'windows', arch: 'x86_64' };
  }
  return invoke<AppInfo>('app_info');
}
