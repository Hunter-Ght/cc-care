import React from 'react';
import { AppInfo } from '../lib/bridge';
import { SupportReport } from '../lib/types';
import { usable } from '../lib/support';

interface Props {
  appInfo: AppInfo | null;
  busy: boolean;
  support: SupportReport | null;
  onCheckUpdate: () => Promise<void>;
  onToggleAutoStart: (enabled: boolean) => Promise<void>;
  autoStart: boolean;
  diagnosticText: string;
  onExportDiagnostic: () => Promise<void>;
}

export const SettingsPage: React.FC<Props> = ({
  appInfo,
  busy,
  support,
  onCheckUpdate,
  onToggleAutoStart,
  autoStart,
  diagnosticText,
  onExportDiagnostic
}) => {
  return (
    <>
      <div className="page-header">
        <div>
          <h1>设置与帮助</h1>
          <p className="page-sub">
            CC Care Windows 预览版 · App {appInfo?.version || '0.37.0'} · 核心与 macOS 同源同步更新
          </p>
        </div>
      </div>

      <div className="card">
        <div className="card-title"><span>系统与更新</span></div>
        <div className="row">
          <div>
            <div className="row-label">登录 Windows 时自动启动（普通用户权限）</div>
            <div className="row-detail">写入当前用户 Run 注册表项，不请求管理员权限，不自动启动或停止 Guard。</div>
          </div>
          <input
            type="checkbox"
            checked={autoStart}
            onChange={e => void onToggleAutoStart(e.target.checked)}
            disabled={busy}
          />
        </div>
        <div className="row">
          <div>
            <div className="row-label">检查公开版更新</div>
            <div className="row-detail">验签发布清单与 SHA-256 哈希，不经非官方来源。</div>
          </div>
          <button className="btn" onClick={() => void onCheckUpdate()} disabled={busy || !usable(support, 'appUpdate')}>
            {usable(support, 'appUpdate') ? '检查更新' : 'Windows 暂不支持'}
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span>脱敏诊断信息</span>
          <button className="btn" onClick={() => void onExportDiagnostic()} disabled={busy || !usable(support, 'diagnostics')}>
            {usable(support, 'diagnostics') ? '读取脱敏诊断' : 'Windows 暂不支持'}
          </button>
        </div>
        {diagnosticText ? (
          <pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto' }}>
            {diagnosticText}
          </pre>
        ) : (
          <div className="row-detail">输出已自动剥离节点密码、订阅链接与账号令牌。</div>
        )}
      </div>
    </>
  );
};
