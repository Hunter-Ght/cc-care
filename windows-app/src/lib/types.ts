export type NavPage = 'workbench' | 'connection' | 'claude' | 'data' | 'settings';

export interface EnvironmentRow {
  environment: string;
  label: string;
  state: 'active' | 'archived';
  configured: boolean;
  node?: string;
  country?: string;
  busy?: boolean;
  running?: boolean;
  serviceLoaded?: boolean;
}

export interface DevAccelerationCategory {
  id: string;
  label: string;
  detail: string;
  hosts: string[];
}

export interface DevAccelerationStatus {
  environment: string;
  supported: boolean;
  hasTransit?: boolean;
  availableVias?: string[];
  via?: 'host' | 'transit';
  enabled: boolean;
  categories: string[];
  port: number | null;
  catalog: DevAccelerationCategory[];
}

export interface SupportReport {
  schema: number;
  platform: string;
  features: Record<string, { label: string; status: string }>;
  releaseCore: string[];
  releaseReady: boolean;
  notReady: string[];
}

export interface DashboardData {
  environment: string;
  label?: string;
  configured: boolean;
  backend?: 'private' | 'shared';
  guard: string;
  reason?: string;
  node?: string;
  nodeProvider?: string;
  country?: string;
  privacyReady: boolean;
  privacy: string;
  vscodeReady: boolean;
  vscode: string;
  browserReady: boolean;
  browser: string;
  browserFingerprint?: string;
  browserTransport?: string;
  cliNetworkSandbox?: string;
  serviceLoaded?: boolean;
  devAcceleration?: DevAccelerationStatus;
  transitPolicy?: { autoFollow?: boolean };
  region?: {
    enabled?: boolean;
    languagePolicy?: string;
    timezone?: string;
    ip?: string;
    country?: string;
  };
  account?: {
    status?: string;
    displayEmail?: string;
    maskedEmail?: string;
  };
  engine?: {
    enabled?: boolean;
    state?: string;
    interfaceName?: string;
    reason?: string;
  };
  setupEvidence?: {
    backgroundRuntimeCurrent?: boolean;
    preparationRuntimeCurrent?: boolean;
    interrupted?: boolean;
  };
}

export interface ProfileData {
  env: string;
  label?: string;
  backend?: 'private' | 'shared';
  node?: string;
  country?: string;
  connectionInterface?: string;
  connectionTransit?: string;
  binary?: string;
  firefox?: string;
  port?: string;
}

export interface ConfirmSpec {
  title: string;
  lead: string;
  steps?: string[];
  preserved?: string[];
  caution?: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
}

export interface SetupStepItem {
  id: string;
  title: string;
  detail: string;
  state: 'waiting' | 'running' | 'done' | 'failed';
}

export interface SetupRunState {
  headline: string;
  steps: SetupStepItem[];
  finished: boolean;
  failedStep?: string;
  errorText?: string;
}
