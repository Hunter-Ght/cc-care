import React from 'react';
import { SetupRunState } from '../lib/types';

interface Props {
  run: SetupRunState | null;
  onDismiss: () => void;
}

export const SetupChecklist: React.FC<Props> = ({ run, onDismiss }) => {
  if (!run) return null;
  return (
    <div className="card">
      <div className="card-title">
        <span>{run.headline}</span>
        {(run.finished || run.failedStep) && (
          <button className="btn" onClick={onDismiss}>收起</button>
        )}
      </div>
      <div className="checklist">
        {run.steps.map(step => (
          <div className="check-item" key={step.id}>
            <span className={`check-dot ${step.state}`}>
              {step.state === 'done' ? '✓' : step.state === 'failed' ? '!' : step.state === 'running' ? '…' : '·'}
            </span>
            <div>
              <div className="row-label">{step.title}</div>
              <div className="row-detail">{step.detail}</div>
            </div>
          </div>
        ))}
      </div>
      {run.errorText && (
        <div className="banner danger">
          <span className="mono">{run.errorText}</span>
        </div>
      )}
    </div>
  );
};
