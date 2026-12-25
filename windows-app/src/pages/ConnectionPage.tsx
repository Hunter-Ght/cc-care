import React, { useEffect, useState } from 'react';
import { ConfirmSpec, DashboardData, ProfileData } from '../lib/types';

interface Props {
  env: string;
  dashboard: DashboardData | null;
  profile: ProfileData | null;
  busy: boolean;
  onSaveDevAccel: (categories: string[], via: 'host' | 'transit') => Promise<void>;
  onToggleTransitAutoFollow: (enabled: boolean) => Promise<void>;
  onTransitRefresh: () => Promise<void>;
  onRunTlsDiagnose: () => Promise<void>;
  onAskConfirm: (spec: ConfirmSpec) => void;
}

export const ConnectionPage: React.FC<Props> = ({
  env,
  dashboard,
  profile,
  busy,
  onSaveDevAccel,
  onToggleTransitAutoFollow,
  onTransitRefresh,
  onRunTlsDiagnose,
  onAskConfirm
}) => {
  const devStatus = dashboard?.devAcceleration;
  const hasTransit = Boolean(devStatus?.hasTransit);
  const availableVias = devStatus?.availableVias?.length ? devStatus.availableVias : (hasTransit ? ['transit', 'host'] : ['host']);
  const savedVia = (devStatus?.via || (hasTransit ? 'transit' : 'host')) as 'host' | 'transit';

  const [draftCats, setDraftCats] = useState<string[]>(devStatus?.categories || []);
  const [draftVia, setDraftVia] = useState<'host' | 'transit'>(savedVia);

  useEffect(() => {
    setDraftCats(devStatus?.categories || []);
    setDraftVia((devStatus?.via || (devStatus?.hasTransit ? 'transit' : 'host')) as 'host' | 'transit');
  }, [env, devStatus?.via, JSON.stringify(devStatus?.categories || []), devStatus?.hasTransit]);

  const savedCatsSorted = [...(devStatus?.categories || [])].sort().join(',');
  const draftCatsSorted = [...draftCats].sort().join(',');
  const devChanged = draftCatsSorted !== savedCatsSorted || (draftCats.length > 0 && draftVia !== savedVia);

  const toggleCategory = (id: string) => {
    setDraftCats(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const catalog = devStatus?.catalog || [
    { id: 'github', label: 'GitHub 代码与 Release 下载', detail: 'github.com、api.github.com、codeload.github.com、objects.githubusercontent.com 等', hosts: [] },
    { id: 'packages', label: 'npm / PyPI / Cargo / Go 包仓库', detail: 'registry.npmjs.org、pypi.org、files.pythonhosted.org、crates.io、proxy.golang.org 等', hosts: [] }
  ];

  const handleSaveDevClick = () => {
    const turningOff = draftCats.length === 0;
    onAskConfirm({
      title: '保存开发下载加速设置',
      lead: turningOff
        ? '将关闭开发下载加速，所有公开代码／包仓库恢复经固定出口 VPS 访问。确认后自动完成重新准备并重启保护。'
        : draftVia === 'transit' && hasTransit
          ? '仅所选公开代码／包仓库的精确 HTTPS(443) 域名走第一跳中转单跳；Claude、Anthropic 及所有其他流量仍严格锁定在最终出口 VPS。'
          : '仅所选公开代码／包仓库的精确 HTTPS(443) 域名由 Guard 经本机普通网络发出（开启日常 Clash TUN 时自动走日常分流）；Claude、Anthropic 及所有其他流量仍严格锁定在固定出口 VPS。',
      steps: [
        '停止当前保护（如运行中）',
        '保存开发下载加速白名单',
        '重新准备专用程序（同步新配置校验）',
        '写入后台保护设置',
        '启动保护并核验最终出口'
      ],
      preserved: ['固定出口 VPS 锁定', '账号与登录资料', '受管设备身份', '日常 Clash 与 Windows 网络'],
      caution: '运行中的 Claude CLI 任务联网会短暂中断约一分钟；请先关闭本环境的专用 VSCode 与 Firefox。',
      confirmLabel: '保存并重新准备启动',
      onConfirm: () => onSaveDevAccel(draftCats, draftVia)
    });
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1>连接与保护</h1>
          <p className="page-sub">内置私有 Mihomo 引擎 · Windows Named Pipe 控制面 · 物理网卡直绑（不改日常 Clash/Wintun）</p>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span>内置专用代理连接</span>
          <span className={`badge ${dashboard?.engine?.state === 'running' ? 'ok' : ''}`}>
            {dashboard?.engine?.state === 'running' ? '引擎运行中' : '未运行'}
          </span>
        </div>
        <div className="row">
          <div>
            <div className="row-label">当前固定出口节点</div>
            <div className="row-detail">{dashboard?.node || profile?.node || '未配置'} · 预期国家：{dashboard?.country || profile?.country || '未设置'}</div>
          </div>
          <button className="btn" onClick={() => void onRunTlsDiagnose()} disabled={busy || !dashboard?.configured}>证书诊断</button>
        </div>
        <div className="row">
          <div>
            <div className="row-label">绑定物理网卡（跳过 Wintun / 虚拟网卡）</div>
            <div className="row-detail">
              {dashboard?.engine?.interfaceName || profile?.connectionInterface || '尚未绑定'} · 内置私有 DoH（1.1.1.1 / 1.0.0.1），不依赖 Windows Dnscache
            </div>
          </div>
        </div>
        {hasTransit && (
          <div className="row">
            <div>
              <div className="row-label">两跳中转策略</div>
              <div className="row-detail">中转入口异常时可一键择优刷新同名中转地址，最终出口 VPS 与身份永不变更。</div>
            </div>
            <div className="btn-group">
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={Boolean(dashboard?.transitPolicy?.autoFollow)}
                  onChange={e => void onToggleTransitAutoFollow(e.target.checked)}
                  disabled={busy}
                />
                自动跟进更稳入口
              </label>
              <button className="btn primary" onClick={() => void onTransitRefresh()} disabled={busy}>一键刷新入口…</button>
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-title">
          <span>开发下载加速（实验，默认关闭）</span>
          <span className={`badge ${devStatus?.enabled ? 'accent' : ''}`}>
            {devStatus?.enabled ? (savedVia === 'transit' ? '第一跳中转' : '本机网络 / Clash TUN') : '已关闭'}
          </span>
        </div>
        <div className="row-detail">
          {draftVia === 'transit' && hasTransit
            ? '勾选后，仅所选公开代码／包仓库的精确 HTTPS(443) 域名在私有内核内走第一跳中转单跳；Claude、Anthropic 及其他所有流量仍严格锁定在最终出口 VPS。'
            : '勾选后，仅所选公开代码／包仓库的精确 HTTPS(443) 域名由 Guard 经本机普通网络发出（开启日常 Clash TUN 时自动走日常分流加速）；自动拦截内网/环回/CGNAT 地址并放行 Clash Fake-IP（198.18.0.0/15），兼容 Windows WFP 严控沙箱。仅作用于 HTTPS 443，git SSH(22) 不经 HTTP 代理。'}
        </div>

        {availableVias.length > 1 && (
          <div className="row">
            <span className="row-label">加速通道</span>
            <div className="seg">
              <button
                type="button"
                className={draftVia === 'transit' ? 'active' : ''}
                onClick={() => setDraftVia('transit')}
                disabled={busy}
              >
                第一跳中转（私有内核）
              </button>
              <button
                type="button"
                className={draftVia === 'host' ? 'active' : ''}
                onClick={() => setDraftVia('host')}
                disabled={busy}
              >
                本机网络（走日常 Clash TUN）
              </button>
            </div>
          </div>
        )}

        {catalog.map(cat => (
          <label className="row" key={cat.id} style={{ cursor: 'pointer' }}>
            <div>
              <div className="row-label">{cat.label}</div>
              <div className="row-detail">{cat.detail}</div>
            </div>
            <input
              type="checkbox"
              checked={draftCats.includes(cat.id)}
              onChange={() => toggleCategory(cat.id)}
              disabled={busy || !dashboard?.configured}
            />
          </label>
        ))}

        {devChanged && (
          <div className="btn-group">
            <button
              className="btn"
              onClick={() => {
                setDraftCats(devStatus?.categories || []);
                setDraftVia(savedVia);
              }}
              disabled={busy}
            >
              放弃
            </button>
            <button className="btn primary" onClick={handleSaveDevClick} disabled={busy}>
              保存并重新准备启动…
            </button>
          </div>
        )}
      </div>
    </>
  );
};
