import { SupportReport } from './types';

export type FeatureStatus = 'available' | 'preview' | 'unsupported';

// Mirrors runtime/platform/support.cjs: the backend refuses unsupported
// features anyway; the UI only avoids offering them.
export function featureStatus(support: SupportReport | null, feature: string): FeatureStatus {
  return (support?.features?.[feature]?.status as FeatureStatus) || 'unsupported';
}

export function usable(support: SupportReport | null, feature: string): boolean {
  return featureStatus(support, feature) !== 'unsupported';
}

export function statusLabel(status: FeatureStatus): string {
  return status === 'available' ? '可用' : status === 'preview' ? '预览' : 'Windows 暂不支持';
}
