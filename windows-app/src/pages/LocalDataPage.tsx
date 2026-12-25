import React, { useState } from 'react';
import { EnvironmentRow } from '../lib/types';

interface Props {
  environments: EnvironmentRow[];
  currentEnv: string;
  busy: boolean;
  onCreateEnv: (label: string) => Promise<void>;
  onSelectEnv: (env: string) => void;
  onScanStorage: () => Promise<void>;
  storageOutput: string;
}

export const LocalDataPage: React.FC<Props> = ({
  environments,
  currentEnv,
  busy,
  onCreateEnv,
  onSelectEnv,
  onScanStorage,
  storageOutput
}) => {
  const [newLabel, setNewLabel] = useState('');

  return (
    <>
      <div className="page-header">
        <div>
          <h1>本地资料与多环境</h1>
          <p className="page-sub">每个环境拥有独立设备身份、独立 .claude 目录（NTFS 仅本人 ACL）、独立 Firefox Profile 与独立端口组</p>
        </div>
      </div>

      <div className="card">
        <div className="card-title"><span>创建新隔离环境</span></div>
        <div className="btn-group">
          <input
            className="input"
            placeholder="例如：美区主力 / 工作号 B"
            value={newLabel}
            onChange={e => setNewLabel(e.target.value)}
            style={{ width: 260 }}
          />
          <button
            className="btn primary"
            disabled={busy || !newLabel.trim()}
            onClick={async () => {
              const name = newLabel.trim();
              setNewLabel('');
              await onCreateEnv(name);
            }}
          >
            创建独立环境
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-title"><span>环境列表（{environments.length}）</span></div>
        {environments.map(item => (
          <div className="row" key={item.environment}>
            <div>
              <div className="row-label">
                {item.label} <span className="mono" style={{ color: 'var(--muted)' }}>({item.environment})</span>
              </div>
              <div className="row-detail">
                {item.configured ? `${item.node || '未选节点'} · ${item.country || '--'}` : '尚未配置出口'}
                {item.serviceLoaded ? ' · 保护运行中' : ''}
              </div>
            </div>
            <button
              className={`btn ${item.environment === currentEnv ? 'primary' : ''}`}
              onClick={() => onSelectEnv(item.environment)}
              disabled={busy}
            >
              {item.environment === currentEnv ? '当前环境' : '切换'}
            </button>
          </div>
        ))}
      </div>

      <div className="card">
        <div className="card-title">
          <span>空间占用检查</span>
          <button className="btn" onClick={() => void onScanStorage()} disabled>Windows 暂不支持</button>
        </div>
        {storageOutput ? (
          <pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto' }}>
            {storageOutput}
          </pre>
        ) : (
          <div className="row-detail">点击“扫描空间”查看各环境缓存、旧版本与备份占用情况。</div>
        )}
      </div>
    </>
  );
};
