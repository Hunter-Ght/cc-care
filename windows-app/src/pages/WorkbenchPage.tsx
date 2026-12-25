import React from 'react';
import { ConfirmSpec, DashboardData, ProfileData, SetupRunState } from '../lib/types';
import { RouteDiagram } from '../components/RouteDiagram';
import { SetupChecklist } from '../components/SetupChecklist';

interface Props {
  env: string;
  dashboard: DashboardData | null;
  profile: ProfileData | null;
  busy: boolean;
  setupRun: SetupRunState | null;
  onDismissSetupRun: () => void;
  onRefresh: () => Promise<void>;
  onStartProtection: () => Promise<void>;
  onStopProtection: () => void;
  onReprepareAndStart: () => void;
  onOpenBrowser: () => Promise<void>;
  onOpenTerminal: () => Promise<void>;
  onAskConfirm: (spec: ConfirmSpec) => void;
  onNavigate: (page: 'connection' | 'claude' | 'data' | 'settings') => void;
}

export const WorkbenchPage: React.FC<Props> = ({
  env,
  dashboard,
  profile,
  busy,
  setupRun,
  onDismissSetupRun,
  onRefresh,
  onStartProtection,
  onStopProtection,
  onReprepareAndStart,
  onOpenBrowser,
  onOpenTerminal,
  onNavigate
}) => {
  const configured = Boolean(dashboard?.configured);
  const running = dashboard?.serviceLoaded === true || dashboard?.guard === 'ready';
  const ready = dashboard?.guard === 'ready';
  const needsReprepare = configured && (!dashboard?.privacyReady || !dashboard?.vscodeReady || !dashboard?.browserReady);

  return (
    <>
      <div className="page-header">
        <div>
          <h1>工作台 · {dashboard?.label || env}</h1>
          <p className="page-sub">Windows 商业版独立环境控制台 — 固定出口核验通过前绝不放行 Claude 流量</p>
        </div>
        <div className="btn-group">
          <button className="btn" onClick={() => void onRefresh()} disabled={busy}>刷新状态</button>
        </div>
      </div>

      <SetupChecklist run={setupRun} onDismiss={onDismissSetupRun} />

      {!configured ? (
        <div className="banner warn">
          <div>
            <strong>当前环境尚未完成内置代理连接配置</strong>
            <div className="row-detail">请先前往「连接与保护」导入节点或订阅并绑定物理网卡。</div>
          </div>
          <button className="btn primary" onClick={() => onNavigate('connection')}>前往连接与保护</button>
        </div>
      ) : needsReprepare ? (
        <div className="banner warn">
          <div>
            <strong>专用程序或配置校验已变化，需要重新准备</strong>
            <div className="row-detail">
              隐私校验：{dashboard?.privacy} · VSCode：{dashboard?.vscode} · 浏览器：{dashboard?.browser}
            </div>
          </div>
          <button className="btn primary" onClick={onReprepareAndStart} disabled={busy}>重新准备并启动…</button>
        </div>
      ) : null}

      <div className="card">
        <div className="card-title">
          <span>出口链路与保护状态</span>
          <span className={`badge ${ready ? 'ok' : running ? 'warn' : ''}`}>
            {ready ? '保护已就绪' : running ? `核验中（${dashboard?.guard}）` : '已停止'}
          </span>
        </div>

        <RouteDiagram dashboard={dashboard} profile={profile} />

        {dashboard?.reason && !ready && (
          <div className="banner danger">
            <span>{dashboard.reason}</span>
          </div>
        )}

        <div className="btn-group">
          {!running ? (
            <button className="btn primary" onClick={() => void onStartProtection()} disabled={busy || !configured || needsReprepare}>
              启动保护
            </button>
          ) : (
            <button className="btn" onClick={onStopProtection} disabled={busy}>
              停止保护…
            </button>
          )}
          <button className="btn" onClick={() => void onOpenTerminal()} disabled={busy || !ready}>
            打开 Claude 终端
          </button>
          <button className="btn" onClick={() => void onOpenBrowser()} disabled={busy || !ready}>
            打开专用 Firefox
          </button>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-title"><span>保护摘要</span></div>
          <div className="row">
            <div>
              <div className="row-label">运行方式</div>
              <div className="row-detail">
                普通模式：所有 HTTPS 连接经 Guard 核验后放行（严控与严格容器模式的 Windows 版尚在开发）
              </div>
            </div>
            <button className="btn" onClick={() => onNavigate('claude')}>设置</button>
          </div>
          <div className="row">
            <div>
              <div className="row-label">开发下载加速</div>
              <div className="row-detail">
                {dashboard?.devAcceleration?.enabled
                  ? `已开启（${dashboard.devAcceleration.via === 'transit' ? '第一跳中转' : '本机网络 / 日常 Clash TUN'} · ${dashboard.devAcceleration.categories.join(', ')}）`
                  : '未开启（所有流量走固定出口 VPS）'}
              </div>
            </div>
            <button className="btn" onClick={() => onNavigate('connection')}>调整</button>
          </div>
        </div>

        <div className="card">
          <div className="card-title"><span>账号与地区一致性</span></div>
          <div className="row">
            <div>
              <div className="row-label">出口地区锁</div>
              <div className="row-detail">
                {dashboard?.region?.enabled
                  ? `已锁定 · ${dashboard.region.timezone || '待核验'} · ${dashboard.region.languagePolicy || 'en-US'}`
                  : '未启用出口地区锁'}
              </div>
            </div>
          </div>
          <div className="row">
            <div>
              <div className="row-label">本地账号记录</div>
              <div className="row-detail">
                {dashboard?.account?.displayEmail || dashboard?.account?.maskedEmail || '尚未观测到登录账号（按本环境独立 .claude 目录隔离）'}
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
