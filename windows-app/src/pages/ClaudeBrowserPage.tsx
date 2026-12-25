import React from 'react';
import { DashboardData, SupportReport } from '../lib/types';
import { featureStatus, statusLabel } from '../lib/support';

interface Props {
  env: string;
  dashboard: DashboardData | null;
  support: SupportReport | null;
  busy: boolean;
}

// Windows shows exactly what this platform does today. Modes that exist on the
// Mac but are not yet built or accepted on Windows are listed as such, never
// offered as working switches.
export const ClaudeBrowserPage: React.FC<Props> = ({ dashboard, support }) => {
  const rows: { feature: string; detail: string }[] = [
    { feature: 'claudeTerminal', detail: 'Claude 在 Windows 上原生运行，所有 HTTPS 连接经本环境的 Guard 核验固定节点与国家后放行，断线不改走其他线路。' },
    { feature: 'strictNative', detail: '让 Claude 和它启动的所有程序只能连 Guard。Windows 上需要专用账户加系统服务实现，尚在开发。' },
    { feature: 'strictContainer', detail: 'Claude 在 Linux 容器里运行，唯一出口是 Guard。Windows 上将使用 Docker Desktop，尚在开发。' },
    { feature: 'browser', detail: '专用 Firefox 与网页登录。Windows 版尚在开发；在此之前请勿用日常浏览器登录 Claude 网页。' },
    { feature: 'vscode', detail: '专用 VSCode 与 Claude 插件面板。Windows 版尚在开发。' }
  ];
  return (
    <>
      <div className="page-header">
        <div>
          <h1>Claude 与浏览器</h1>
          <p className="page-sub">Windows 版当前提供的运行方式与仍在开发的部分</p>
        </div>
      </div>

      <div className="card">
        <div className="card-title"><span>运行方式</span></div>
        {rows.map(r => {
          const s = featureStatus(support, r.feature);
          return (
            <div className="row" key={r.feature}>
              <div>
                <div className="row-label">{support?.features?.[r.feature]?.label || r.feature}</div>
                <div className="row-detail">{r.detail}</div>
              </div>
              <span className={`badge ${s === 'available' ? 'ok' : s === 'preview' ? 'warn' : ''}`}>{statusLabel(s)}</span>
            </div>
          );
        })}
        <div className="row-detail" style={{ marginTop: 8 }}>
          Windows 普通模式下，Claude 与 CC Care 在同一个 Windows 账户中运行：它不会被系统阻止访问本机的代理控制接口。
          Guard 的固定节点、国家和连接链核验照常生效；需要最强隔离时，请等待严控模式或严格容器模式的 Windows 版。
        </div>
      </div>

      <div className="card">
        <div className="card-title"><span>程序状态</span></div>
        <div className="row">
          <div>
            <div className="row-label">设备信息保护</div>
            <div className="row-detail">{dashboard?.privacy || '未检查'}</div>
          </div>
          <span className={`badge ${dashboard?.privacyReady ? 'ok' : 'warn'}`}>
            {dashboard?.privacyReady ? '已通过' : '需准备'}
          </span>
        </div>
      </div>
    </>
  );
};
