import React from 'react';
import { ConfirmSpec } from '../lib/types';

interface Props {
  spec: ConfirmSpec | null;
  busy: boolean;
  onCancel: () => void;
}

export const ConfirmModal: React.FC<Props> = ({ spec, busy, onCancel }) => {
  if (!spec) return null;
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="modal-card">
        <h2>{spec.title}</h2>
        <div style={{ fontSize: '13px', color: 'var(--muted)' }}>{spec.lead}</div>
        {spec.steps && spec.steps.length > 0 && (
          <div>
            <div style={{ fontSize: '12px', fontWeight: 650, marginBottom: 4 }}>将按顺序执行：</div>
            <ol className="modal-list">
              {spec.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </div>
        )}
        {spec.preserved && spec.preserved.length > 0 && (
          <div className="btn-group">
            {spec.preserved.map((p, i) => (
              <span className="badge ok" key={i}>保留：{p}</span>
            ))}
          </div>
        )}
        {spec.caution && (
          <div className="banner warn">
            <span>{spec.caution}</span>
          </div>
        )}
        <div className="modal-footer">
          <button className="btn" onClick={onCancel} disabled={busy}>取消</button>
          <button
            className={`btn ${spec.danger ? 'danger' : 'primary'}`}
            onClick={() => void spec.onConfirm()}
            disabled={busy}
          >
            {spec.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
