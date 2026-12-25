import React, { useCallback, useEffect, useState } from 'react';
import { AppInfo, getAppInfo, runCacJson } from './lib/bridge';
import { ConfirmSpec, DashboardData, EnvironmentRow, NavPage, ProfileData, SetupRunState, SupportReport } from './lib/types';
import { ConfirmModal } from './components/ConfirmModal';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { ConnectionPage } from './pages/ConnectionPage';
import { ClaudeBrowserPage } from './pages/ClaudeBrowserPage';
import { LocalDataPage } from './pages/LocalDataPage';
import { SettingsPage } from './pages/SettingsPage';

export const App: React.FC = () => {
  const [page, setPage] = useState<NavPage>('workbench');
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [environments, setEnvironments] = useState<EnvironmentRow[]>([]);
  const [env, setEnv] = useState<string>('default');
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [support, setSupport] = useState<SupportReport | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [confirmSpec, setConfirmSpec] = useState<ConfirmSpec | null>(null);
  const [setupRun, setSetupRun] = useState<SetupRunState | null>(null);
  const [toast, setToast] = useState<string>('');
  const [autoStart, setAutoStart] = useState<boolean>(false);
  const [storageOutput, setStorageOutput] = useState<string>('');
  const [diagnosticText, setDiagnosticText] = useState<string>('');

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(prev => (prev === msg ? '' : prev)), 4000);
  }, []);

  const refreshAll = useCallback(async (targetEnv?: string) => {
    setBusy(true);
    try {
      const rows = await runCacJson<EnvironmentRow[]>(['desktop', 'environments']);
      setEnvironments(rows);
      const chosen = targetEnv || (rows.some(r => r.environment === env) ? env : rows[0]?.environment || 'default');
      setEnv(chosen);
      const dash = await runCacJson<DashboardData>(['desktop', 'dashboard', chosen]);
      setDashboard(dash);
      if (dash.configured) {
        const prof = await runCacJson<ProfileData>(['desktop', 'profile', chosen]).catch(() => null);
        setProfile(prof);
      } else {
        setProfile(null);
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [env, notify]);

  useEffect(() => {
    void getAppInfo().then(setAppInfo);
    void runCacJson<{ support: SupportReport }>(['desktop', 'platform-info']).then(r => setSupport(r.support)).catch(() => setSupport(null));
    void refreshAll();
  }, []);

  const executeSetupPipeline = useCallback(async (
    headline: string,
    saveStep?: { title: string; detail: string; run: () => Promise<void> }
  ) => {
    const needStop = Boolean(dashboard?.serviceLoaded || dashboard?.guard === 'ready');
    const steps: SetupRunState['steps'] = [
      ...(needStop ? [{ id: 'stop', title: '停止保护', detail: '安全停止当前后台 Guard', state: 'waiting' as const }] : []),
      ...(saveStep ? [{ id: 'save', title: saveStep.title, detail: saveStep.detail, state: 'waiting' as const }] : []),
      { id: 'prepare', title: '准备专用程序', detail: '校验隐私 Hook、专用 VSCode 插件与 Firefox', state: 'waiting' },
      { id: 'deploy', title: '写入后台设置', detail: '写入启动器与 Windows 后台保护定义', state: 'waiting' },
      { id: 'start', title: '启动保护并核验出口', detail: '核验固定出口 IP、国家与私有引擎链路', state: 'waiting' }
    ];
    const updateStep = (id: string, state: 'running' | 'done' | 'failed', err?: string) => {
      setSetupRun(prev => {
        const base = prev || { headline, steps, finished: false };
        return {
          ...base,
          steps: base.steps.map(s => (s.id === id ? { ...s, state } : s)),
          failedStep: state === 'failed' ? id : base.failedStep,
          errorText: err || base.errorText
        };
      });
    };

    setSetupRun({ headline, steps, finished: false });
    setBusy(true);
    let current = '';
    try {
      if (needStop) {
        current = 'stop';
        updateStep('stop', 'running');
        await runCacJson(['guard', 'stop', '--env', env]);
        updateStep('stop', 'done');
      }
      if (saveStep) {
        current = 'save';
        updateStep('save', 'running');
        await saveStep.run();
        updateStep('save', 'done');
      }
      current = 'prepare';
      updateStep('prepare', 'running');
      await runCacJson(['desktop', 'workflow-next', env]);
      updateStep('prepare', 'done');

      current = 'deploy';
      updateStep('deploy', 'running');
      const plan = await runCacJson<{ id: string }>(['desktop', 'deployment-plan', env]);
      await runCacJson(['desktop', 'deployment-apply', env, plan.id]);
      updateStep('deploy', 'done');

      current = 'start';
      updateStep('start', 'running');
      await runCacJson(['desktop', 'ready', env]);
      updateStep('start', 'done');

      setSetupRun(prev => (prev ? { ...prev, headline: '保护已重新启动', finished: true } : null));
      notify('保护已重新启动并验证通过');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (current) updateStep(current, 'failed', msg);
      notify(msg);
    } finally {
      setBusy(false);
      await refreshAll(env);
    }
  }, [dashboard?.guard, dashboard?.serviceLoaded, env, notify, refreshAll]);

  const handleSaveDevAccel = async (categories: string[], via: 'host' | 'transit') => {
    setConfirmSpec(null);
    await executeSetupPipeline('正在保存开发下载加速并重启保护', {
      title: '保存开发下载加速',
      detail: `更新白名单（${categories.length ? `${via} · ${categories.join(', ')}` : '关闭'}）`,
      run: async () => {
        await runCacJson(['desktop', 'dev-acceleration-apply', JSON.stringify({ env, categories, via })]);
      }
    });
  };

  const handleTransitRefresh = async () => {
    setBusy(true);
    try {
      const plan = await runCacJson<{ id: string; changed: boolean }>([
        'desktop',
        'transit-refresh-plan',
        JSON.stringify({ env, acknowledgeEndpointDNS: true })
      ]);
      if (!plan.changed) {
        notify('当前中转入口已是最优，无需重启');
        return;
      }
      await executeSetupPipeline('正在刷新中转入口并重启保护', {
        title: '刷新中转入口',
        detail: '仅更新第一跳中转入口，最终出口 VPS 保持不变',
        run: async () => {
          await runCacJson(['desktop', 'transit-refresh-apply', env, plan.id]);
        }
      });
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const navItems: Array<{ id: NavPage; label: string }> = [
    { id: 'workbench', label: '工作台' },
    { id: 'connection', label: '连接与保护' },
    { id: 'claude', label: 'Claude 与浏览器' },
    { id: 'data', label: '本地资料' },
    { id: 'settings', label: '设置与帮助' }
  ];

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-title">CC Care</span>
          <span className="badge accent">Win 预览版</span>
        </div>

        <div className="env-picker">
          <label htmlFor="env-select">当前环境</label>
          <select
            id="env-select"
            value={env}
            disabled={busy}
            onChange={e => {
              const next = e.target.value;
              setEnv(next);
              void refreshAll(next);
            }}
          >
            {environments.length === 0 ? (
              <option value="default">default</option>
            ) : (
              environments.map(item => (
                <option key={item.environment} value={item.environment}>
                  {item.label} ({item.environment})
                </option>
              ))
            )}
          </select>
        </div>

        <nav className="nav-list">
          {navItems.map(item => (
            <button
              key={item.id}
              className={`nav-btn ${page === item.id ? 'active' : ''}`}
              onClick={() => setPage(item.id)}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div>App {appInfo?.version || ''}{support && !support.releaseReady ? ' · 预览版' : ''}</div>
          <div>共享核心 · Windows x64</div>
        </div>
      </aside>

      <main className="main-area">
        {support && !support.releaseReady && (
          <div className="card" role="status" style={{ borderColor: 'var(--warn, #d97706)' }}>
            <div className="card-title"><span>Windows 预览版</span></div>
            <div className="row-detail">
              这一版还没有在 Windows 电脑上完成验收，只用于测试，请不要用它登录或使用真实的 Claude 账号。
              尚未验收：{support.notReady.map(id => support.features[id]?.label || id).join('、')}。
            </div>
          </div>
        )}
        {page === 'workbench' && (
          <WorkbenchPage
            env={env}
            dashboard={dashboard}
            profile={profile}
            busy={busy}
            setupRun={setupRun}
            onDismissSetupRun={() => setSetupRun(null)}
            onRefresh={() => refreshAll(env)}
            onStartProtection={async () => {
              setBusy(true);
              try {
                await runCacJson(['desktop', 'ready', env]);
                notify('保护已启动，固定出口核验通过');
              } catch (e) {
                notify(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
                await refreshAll(env);
              }
            }}
            onStopProtection={() => {
              setConfirmSpec({
                title: '停止当前环境保护？',
                lead: '停止后本环境的 Claude 会立即断网；账号、节点和工作资料保留，不影响日常 Clash 与 Windows 网络。',
                confirmLabel: '停止保护',
                onConfirm: async () => {
                  setConfirmSpec(null);
                  setBusy(true);
                  try {
                    await runCacJson(['guard', 'stop', '--env', env]);
                    notify('保护已停止');
                  } catch (e) {
                    notify(e instanceof Error ? e.message : String(e));
                  } finally {
                    setBusy(false);
                    await refreshAll(env);
                  }
                }
              });
            }}
            onReprepareAndStart={() => {
              setConfirmSpec({
                title: '重新准备专用程序并启动保护？',
                lead: '将按顺序停止保护、重新准备专用程序、写入后台设置并启动核验出口。',
                steps: ['停止当前保护（如运行中）', '准备专用程序', '写入后台设置', '启动保护并核验出口'],
                preserved: ['固定出口节点', '账号与登录资料', '受管设备身份'],
                confirmLabel: '重新准备并启动',
                onConfirm: async () => {
                  setConfirmSpec(null);
                  await executeSetupPipeline('正在重新准备并启动');
                }
              });
            }}
            onOpenBrowser={async () => {
              try {
                await runCacJson(['desktop', 'browser-web', env]);
              } catch (e) {
                notify(e instanceof Error ? e.message : String(e));
              }
            }}
            onOpenTerminal={async () => {
              try {
                await runCacJson(['desktop', 'terminal-open', JSON.stringify({ env })]);
              } catch (e) {
                notify(e instanceof Error ? e.message : String(e));
              }
            }}
            onAskConfirm={setConfirmSpec}
            onNavigate={setPage}
          />
        )}

        {page === 'connection' && (
          <ConnectionPage
            env={env}
            dashboard={dashboard}
            profile={profile}
            busy={busy}
            onSaveDevAccel={handleSaveDevAccel}
            onToggleTransitAutoFollow={async enabled => {
              try {
                await runCacJson(['desktop', 'transit-policy-set', JSON.stringify({ env, autoFollow: enabled })]);
                notify(enabled ? '已开启中转自动跟进' : '已关闭中转自动跟进');
                await refreshAll(env);
              } catch (e) {
                notify(e instanceof Error ? e.message : String(e));
              }
            }}
            onTransitRefresh={handleTransitRefresh}
            onRunTlsDiagnose={async () => {
              try {
                await runCacJson(['desktop', 'tls-diagnose', env]);
                notify('证书诊断完成');
              } catch (e) {
                notify(e instanceof Error ? e.message : String(e));
              }
            }}
            onAskConfirm={setConfirmSpec}
          />
        )}

        {page === 'claude' && (
          <ClaudeBrowserPage env={env} dashboard={dashboard} support={support} busy={busy} />
        )}

        {page === 'data' && (
          <LocalDataPage
            environments={environments}
            currentEnv={env}
            busy={busy}
            onCreateEnv={async label => {
              try {
                const created = await runCacJson<{ environment: string }>(['desktop', 'environment-create', JSON.stringify({ label })]);
                notify(`已创建独立环境：${label}`);
                await refreshAll(created.environment);
              } catch (e) {
                notify(e instanceof Error ? e.message : String(e));
              }
            }}
            onSelectEnv={next => {
              setEnv(next);
              void refreshAll(next);
            }}
            onScanStorage={async () => {
              try {
                const res = await runCacJson(['desktop', 'storage-scan', 'normal']);
                setStorageOutput(JSON.stringify(res, null, 2));
              } catch (e) {
                notify(e instanceof Error ? e.message : String(e));
              }
            }}
            storageOutput={storageOutput}
          />
        )}

        {page === 'settings' && (
          <SettingsPage
            appInfo={appInfo}
            busy={busy}
            support={support}
            onCheckUpdate={async () => {
              try {
                const res = await runCacJson<{ state?: string; latest?: string }>(['desktop', 'app-update-check']);
                notify(res.latest ? `最新版本：${res.latest}（${res.state || '已检查'}）` : '当前已是最新公开版');
              } catch (e) {
                notify(e instanceof Error ? e.message : String(e));
              }
            }}
            onToggleAutoStart={async enabled => {
              try {
                await runCacJson(['desktop', 'win-autostart', JSON.stringify({ enabled, executable: appInfo?.executable || '' })]);
                setAutoStart(enabled);
                notify(enabled ? '已开启登录自动启动' : '已关闭登录自动启动');
              } catch (e) {
                notify(e instanceof Error ? e.message : String(e));
              }
            }}
            autoStart={autoStart}
            diagnosticText={diagnosticText}
            onExportDiagnostic={async () => {
              try {
                const res = await runCacJson(['desktop', 'diagnostic', env]);
                setDiagnosticText(JSON.stringify(res, null, 2));
              } catch (e) {
                notify(e instanceof Error ? e.message : String(e));
              }
            }}
          />
        )}
      </main>

      <ConfirmModal spec={confirmSpec} busy={busy} onCancel={() => setConfirmSpec(null)} />
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
};
