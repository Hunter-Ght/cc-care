import React from 'react';
import { DashboardData, ProfileData } from '../lib/types';

interface Props {
  dashboard: DashboardData | null;
  profile: ProfileData | null;
}

export const RouteDiagram: React.FC<Props> = ({ dashboard, profile }) => {
  const iface = dashboard?.engine?.interfaceName || profile?.connectionInterface || '未绑定物理网卡';
  let transitName: string | null = null;
  if (profile?.connectionTransit && profile.connectionTransit !== 'null') {
    try {
      transitName = JSON.parse(profile.connectionTransit)?.name || null;
    } catch {
      transitName = null;
    }
  }
  const nodeName = dashboard?.node || profile?.node || '未选择出口节点';
  const country = dashboard?.country || profile?.country || '';
  const guardOk = dashboard?.guard === 'ready';

  return (
    <div className="route-strip">
      <div className="route-hop">
        <span className="hop-k">本机物理网卡</span>
        <span className="hop-v">{iface}</span>
      </div>
      <span className="route-arrow">→</span>
      <div className="route-hop">
        <span className="hop-k">Guard 保护门</span>
        <span className="hop-v">{guardOk ? '已核验放行' : dashboard?.guard || '未启动'}</span>
      </div>
      {transitName && (
        <>
          <span className="route-arrow">→</span>
          <div className="route-hop">
            <span className="hop-k">第一跳中转</span>
            <span className="hop-v">{transitName}</span>
          </div>
        </>
      )}
      <span className="route-arrow">→</span>
      <div className="route-hop">
        <span className="hop-k">固定出口 VPS</span>
        <span className="hop-v">{nodeName}{country ? ` · ${country}` : ''}</span>
      </div>
    </div>
  );
};
